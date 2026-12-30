---
title: Instances
description: "An Instance is one replica of an OMENative component, a single pod or a leader and its workers, whose identity, phase, operation and failures OME records on the component's InferenceReplica."
since: v1.3
---

An Instance is one replica of an OMENative component: a single pod, or a leader pod and its workers. OME creates, updates, repairs, moves and removes each Instance as one unit. On the component's InferenceReplica, it reports the Instances' phases, revisions, pod counts and current operations, so you can see what each one is doing and why one failed. The autoscaler, `minReplicas` and `maxReplicas` count Instances, not pods.

By default, an update brings an Instance's new pods up and serving before it drains the old ones, even when the Instance is a multi-node gang. A revision that keeps failing for a reason of its own is retried with backoff and then held. Readiness deadlines, restart policies, migration off a node, rollout pauses, scale-down and teardown also act on whole Instances.

## What an Instance is

A single-pod Instance runs one pod. When the component has a `leader` and a `worker`, each Instance runs a leader pod and `worker.size` worker pods, which share one phase, one revision and one operation. When the scheduler-plugins PodGroup CRD is installed, OME also creates a PodGroup for each multi-pod Instance, so that a gang-aware scheduler places all its pods or none. [Gang scheduling](../serving/gang-scheduling.md#bring-a-gang-aware-scheduler) explains how to choose one, such as the alpha [OME scheduler](../scheduling/ome-scheduler.md).

OME writes a component's InferenceReplica, named `{isvc}-{component}`, from the InferenceService, and records the Instances in its status. You change the component in the InferenceService, and get or describe the InferenceReplica to see what OME is doing.

For example, this InferenceService serves the model and runtime from [Serve your first model](../../getting-started/serve-your-first-model.md) on OMENative, with two engine Instances:

```yaml title="qwen3-0-6b-isvc.yaml"
apiVersion: ome.io/v1beta1
kind: InferenceService
metadata:
  name: qwen3-0-6b
  namespace: qwen3-0-6b
spec:
  deploymentMode: OMENative
  model:
    name: qwen3-0-6b
  runtime:
    name: srt-qwen3-0-6b
  engine:
    minReplicas: 2
    maxReplicas: 2
```

OME creates the InferenceReplica `qwen3-0-6b-engine` and two single-pod Instances, 0 and 1. Pod names follow the pattern `{isvc}-{component}-{index}-{runner}-{ordinal}`, so the Instances run `qwen3-0-6b-engine-0-default-0` and `qwen3-0-6b-engine-1-default-0`. The ordinal numbers a runner's pods from `0`. When the default [SurgeThenDrain](../architecture/omenative-update-strategies.md#surgethendrain) strategy updates a single-pod Instance, the new pod takes the other ordinal, so after one update, Instance 0 runs `qwen3-0-6b-engine-0-default-1`.

### Index

An Instance keeps its index for life, in its pod names, its `ome.io/instance-index` label and `OME_INSTANCE_INDEX`. A new Instance takes the lowest free index. A migration, or a SurgeThenDrain update of a multi-pod Instance, starts the replacement at a new index and then removes the old Instance, so the indices can have gaps.

On scale-down, OME first keeps the Instances that a migration or a multi-pod surge is handing over, with their replacements. It fills the remaining places with the Instances that have no pod on a cordoned node — `Ready` ones before the others, lowest indices first — and removes the rest. So an Instance with a pod on a cordoned node leaves before any other, even a `Ready` Instance at the lowest index.

An Instance sits on a cordoned node when any of its pods, a worker included, still runs on a node marked unschedulable, as `kubectl cordon` does; a terminating or finished pod doesn't count. Cordoning a node therefore steers the next scale-down, an autoscaler's included, toward the node's Instances, and when the [scale-down budget](../../guides/operate-ome/configure-the-controller.md#pace-omenative-scale-ups-and-scale-downs) splits the deletions into waves, those Instances go in the first ones.

A rebuild in progress is kept work. When an update is rebuilding an Instance — recreating its pods, or updating them in place: the `Drain` and `InPlace` [steps](#operations) — a scale-down doesn't throw the rebuild away for a `Ready` Instance that still owes the same update, and the Instance keeps its place even when the pods the update replaces sit on a cordoned node. A rebuild toward a revision under a [retry backoff or hold](#what-ome-does-with-a-failed-instance) protects nothing.

The keep also sets the pace. While the kept Instance serves nothing, its rebuild still coming up, retiring a serving Instance too would take away capacity the kept one can't give back yet. So a leaving Instance with a pod still in [rotation](#readiness-and-availability) keeps serving, out of `Deleting`, until the kept Instance serves again or its rebuild fails on its revision; the leaving Instances with no pod in rotation, and the ones already `Deleting`, go at once. The component keeps serving through the scale-down what it served before it, and the scale lands one rebuild later. A [SurgeThenDrain](../architecture/omenative-update-strategies.md#surgethendrain) update, the default, never causes the wait — its source keeps serving while the replacement comes up — and neither does a repair or a [restart](instance-restart-policy.md): only an update's rebuild is waited on.

OME records one Normal `ScaleDownWaitsForRebuild` event on the InferenceService for each Instance the scale-down keeps serving: once per Instance, not once per pass. The message names the Instance waited on — the lowest-indexed kept one being rebuilt — and the revision its rebuild serves. For the example's engine, scaled from two Instances to one while an update recreates Instance 0's pods:

```bash
kubectl get events -n qwen3-0-6b --field-selector reason=ScaleDownWaitsForRebuild \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE     MESSAGE
Normal   OMENative component=engine instance=1: scale-down keeps this Instance serving until component=engine instance=0 serves revision qwen3-0-6b-engine-a41b7e90
```

### Incarnation

A new Instance starts at incarnation `1`, and so does the replacement in a migration or a multi-pod surge. A restart raises the incarnation by one, and so does an update that deletes the pods and creates them again under the same names. It stays the same through an in-place update, a SurgeThenDrain update of a single-pod Instance, and the rebuild of a failed or `Pending` Instance. The pods carry it in the `ome.io/instance-incarnation` label, which tells a recreated pod from the one it replaced.

### Runners

Each pod belongs to a runner, the part it plays in its Instance: `default` in a single-pod Instance, or `leader` and `worker` in a multi-pod one. The `ome.io/runner` label names it. Through `OME_*` environment variables, a pod learns its runner and position and, in a multi-pod Instance, the leader's address, its rank and the pod count. [Pod labels and environment](../architecture/deployment-modes.md#pod-labels-and-environment) lists them.

## Instance status {#where-instance-status-lives}

OME keeps a status row for each Instance, an [OMENativeInstanceStatus](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-OMENativeInstanceStatus), on the component's InferenceReplica only. The InferenceService gets the component's totals, under `status.components.{component}.lifecycle`: see [Lifecycle status](../architecture/deployment-modes.md#lifecycle-status). List the example's InferenceReplica:

```bash
kubectl get inferencereplica qwen3-0-6b-engine -n qwen3-0-6b
```

```output
NAME                COMPONENT   DESIRED   CURRENT   READY   AVAILABLE   AGE
qwen3-0-6b-engine   engine      2         2         2       2           5m
```

`DESIRED` is the number of Instances the component should run, `CURRENT` the number with a status row, in any phase, and `READY` and `AVAILABLE` the counts from [Readiness and availability](#readiness-and-availability). The short name `irep` works too.

[kubectl ome instance](../../reference/kubectl-ome/instance.md) reads the rows: `list` prints a line for each Instance, and `status` shows one Instance with its operation, last failure, pods and warning events. With the chart, OME stores the rows in the compact `ColumnarV2` encoding when that's smaller than a plain list, and the command reads either: see [Change the status encoding](../../guides/omenative/change-the-status-encoding.md).

## Instance phases

An Instance's phase says what it's doing. In `Creating`, `Updating`, `Migrating` and `Deleting`, an operation is in flight, and usually in `Restarting` too: `Restarting` with no operation means a `Ready` Instance's pods stopped serving, as [The phase follows the pods](#the-phase-follows-the-pods) explains. `Ready`, `Pending` and `Failed` are resting phases. A `Failed` Instance can still hold the operation that failed.

| Phase | What it means | What comes next |
| --- | --- | --- |
| `Creating` | OME is creating the pods of a new, `Pending` or failed Instance, or of the replacement in a migration or a multi-pod surge. | `Ready`, or `Failed` |
| `Ready` | The last operation finished with every pod ready, and nothing is in flight — or a failed update's Instance keeps serving on its old revision: see [The phase follows the pods](#the-phase-follows-the-pods). | `Updating`, `Restarting`, `Migrating`, `Deleting`, `Pending` or, for a failed update's Instance, `Failed` |
| `Updating` | OME is moving the Instance to a new revision, as its [update strategy](../architecture/omenative-update-strategies.md) says. | `Ready` on the new revision, or `Failed` |
| `Restarting` | With an operation: OME is recreating all the pods at the next incarnation, after a crash loop or, under `RecreateInstanceOnPodRestart`, when a pod restarts, fails or goes missing. See [Instance restart policy](instance-restart-policy.md). With none: a `Ready` Instance's pods stopped serving, and they're coming back without OME's help: see [The phase follows the pods](#the-phase-follows-the-pods). | `Ready`, or `Failed` |
| `Migrating` | The Instance keeps serving while its replacement starts on other nodes. See [Migration and transient scale](migration-and-transient-scale.md). | Removed once the replacement is `Ready`. If the migration fails, `Ready`, or `Failed` when its pods aren't all ready. |
| `Pending` | A `Ready` Instance lost all its pods: see [Demotion to Pending](#demotion-to-pending). Under `RecreateInstanceOnPodRestart`, an Instance rests here only during a `freeze` pause. | `Creating` or, under `RecreateInstanceOnPodRestart`, `Restarting` |
| `Failed` | An operation on the Instance failed: see [When an Instance fails](#when-an-instance-fails). | `Creating`, `Ready` or `Updating`: see [What OME does with a failed Instance](#what-ome-does-with-a-failed-instance). |
| `Deleting` | The component is scaling down, and OME is draining and deleting the pods. | Removed once its pods are gone |

A `Deleting` Instance whose drain runs past its deadline doesn't fail. OME sets the InferenceReplica's `DrainOverdue` condition and records one `DrainOverdue` warning event: see [Recover stuck deletions](../../guides/omenative/recover-stuck-deletions.md).

### The phase follows the pods

OME reads the published phase of a `Ready` Instance, and of one whose update failed, against the pods of the same pass, so the phase never contradicts the pod counts beside it — in both directions:

- **`Restarting`, with no operation.** A `Ready` Instance with nothing in flight shows `Restarting` when it still has pods but they stop serving as a set: fewer than its desired number of pods are live, or a live pod is short of the bar the Instance passed to enter `Ready` — every container ready, with the `ome.io/serving` gate `True`. The set is down, and the kubelet or the [restart policy](instance-restart-policy.md) is bringing it back, so there's nothing to retry or reset. The Instance keeps its `runningRevision` and `readySince`, and shows `Ready` again on its own once the set serves — as soon as every pod's containers are ready with the gate `True`, even before the kubelet folds the gate into the pods' `Ready` conditions. A multi-pod Instance reads as its whole set: one crashed worker is enough, even while the leader keeps serving. With no pods left at all, the Instance shows `Pending` instead: see [Demotion to Pending](#demotion-to-pending).
- **`Ready`, after a failed update.** An Instance whose update to a new revision failed shows `Ready` while the pods of the revision it runs all keep serving: the replacement failed, the Instance didn't. Only the pods on its own revision are read, so a crash-looping replacement beside them changes nothing. The failed attempt stays on the row — `lastFailure`, the `targetRevision` it was for and the [retry backoff](#what-ome-does-with-a-failed-instance) — and the source of a failed multi-pod surge shows `Ready` this way with its `Update` operation still recorded while OME removes the replacement. The Instance shows `Failed` again once the pods it runs stop serving.

These phases describe the pods; they change nothing about what OME does next. The restart policy, the retry backoff and a revision hold act as if the phase hadn't moved, and while a rollout is stuck on the failure, `lastFailure` and the `RolloutStalled` condition keep it visible. The InferenceReplica's `Ready` condition reads the phases as published, so a failed update whose old pods keep serving doesn't set it `False` with `InstanceFailed`.

### Demotion to Pending

A `Ready` Instance whose pods are all gone can't keep claiming `Ready`, so OME writes it `Pending`. Only the phase changes: the Instance keeps its counters, its revisions and its [incarnation](#incarnation), and the running revision it keeps is the one the rebuild uses. An Instance with an [operation](#operations) in flight is never demoted: the operation owns its phase. The [restart policy](instance-restart-policy.md) decides what brings the Instance back:

- Under `None`, the default for single-pod Instances, an Instance that loses all its pods shows `Pending`, and the next create rebuilds its pods. While the rollout is [paused](../../guides/roll-out-changes/pause-and-resume-a-rollout.md#what-a-pause-holds), at either depth, no create starts, so the Instance stays `Pending` until you resume.
- Under `RecreateInstanceOnPodRestart`, the loss is the restart pass's to repair, so the Instance shows `Restarting`, not `Pending` — during a plain pause too, since repairs go on at `true`. Only a `freeze` pause suspends repairs, so under one the Instance is demoted and waits. Once you lower the pause to `true` or resume, the restart pass reads the demoted Instance as it reads a `Ready` one and rebuilds it at the revision it kept. The rebuild recovers lost capacity, so it doesn't wait for the update strategy's `maxUnavailable`.

While nothing is paused, the pass that rebuilds the Instance acts on the loss right away, and no event marks the transition. A pause holds that pass, so there OME proves the loss and announces it: it screens the Instance's pods on its cache and confirms against the API server — cache lag can never demote an Instance whose pods still run — and records one `InstanceDemoted` warning event on the InferenceService. A terminating pod still backs its Instance: it leaves on its own, so the demotion waits until the loss is settled. For the example's Instance 0, whose pod a node drain deleted during a pause:

```bash
kubectl get events -n qwen3-0-6b --field-selector reason=InstanceDemoted \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE      MESSAGE
Warning   Instance 0 (component=engine) demoted Ready→Pending: no live pods back the Ready phase
```

A pod in a terminal phase backs nothing, though it still exists: the kubelet leaves a pod it evicts for node pressure in `Failed`, and such a pod never goes away on its own. The Instance is demoted over it, and the reason names it, with the phase and the reason the kubelet recorded: `no live pods back the Ready phase; terminal pod qwen3-0-6b-engine-0-default-0 (Failed/Evicted) still hold the Instance's pod names`. The rebuild deletes those pods before it creates its own.

## Readiness and availability

OME counts an Instance's pods in three states, and the InferenceReplica counts the Instances that have enough pods in each:

| State | A pod counts when | Instance count |
| --- | --- | --- |
| Ready | All its containers are ready: its `ContainersReady` condition is `True`. | `readyReplicas` |
| Serving | Its `Ready` condition is `True`, OME has set its `ome.io/serving` readiness gate to `True`, and it isn't terminating. In a multi-pod Instance, no pod counts unless the leader does: a gang serves only through its leader. | `servingReplicas` |
| Available | Its `Ready` condition is `True`, it's listed on the component's headless Service, and it isn't terminating. When `minReadySeconds` is more than `0`, the condition must have been `True` for at least that long. | `availableReplicas` |

An Instance counts toward a state when at least its desired number of pods do, so it still counts during a surge. The `maxUnavailable` budget of the [update strategy](../architecture/omenative-update-strategies.md#pacing-with-rollingupdate) and the InferenceReplica's `Ready` condition count serving Instances.

A gang serves only through its leader. The Services that route the component's requests publish only leader pods, never a worker: a worker runs the distributed runtime and takes no requests, so its readiness says nothing about whether its Instance serves. While the leader serves, every serving pod counts, workers included, and a lost worker just lowers the count by one. When the leader doesn't — its pod is gone or terminating, or its node stopped reporting and the control plane revoked its `Ready` condition — the Instance serves nothing: its `servingPodCount` is `0` and it drops out of `servingReplicas`, however many workers keep the readiness gate `True`.

The headless Service lists pods as soon as they have an IP address, so that a leader and its workers can find each other while they start. The listing alone makes no pod Available: a starting pod is on the Service before its `Ready` condition is `True`, and counts only once it is. So `availableReplicas` never runs ahead of `readyReplicas` while pods start, and with `minReadySeconds` at `0`, a pod becomes Available the moment it enters rotation.

OME controls rotation with the `ome.io/serving` readiness gate: a pod is `Ready`, and in rotation, only while the gate is `True`. OME sets the gate once the containers of all the Instance's pods are ready, so a gang enters rotation together. It marks the Instance `Ready` once all its pods have been `Ready` for `lifecycle.minReadySeconds`, `0` by default. It clears the gate before it drains a pod or, by default, updates one in place. [Ready versus available](../../guides/roll-out-changes/pace-rollouts-with-min-ready-seconds.md#ready-versus-available) explains how `minReadySeconds` paces rollouts.

## Operations

Before OME creates, deletes or replaces an Instance's pods, it records the work as the Instance's `operation`, with a type and a step, and clears it when the work finishes. The record is in the InferenceReplica's status, so a restarted manager carries the work on from the step it reached. [InstanceOperation](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-InstanceOperation) lists its fields. The types and their steps are:

| Type | Steps |
| --- | --- |
| `Create` | `CreatePods` |
| `Update` | `InPlace`, `Drain`, `Surge`, `SurgeDrain`, `GangSurgeTarget`, `GangSurgeTargetCleanup` or `Parked` |
| `Restart` | `Drain` |
| `Migrate` | `CreateSurge`, on the source and its replacement |
| `Delete` | `Drain` |

In an update, `InPlace` updates the containers in their pods, `Drain` recreates the pods, and the steps with `Surge` in their names belong to a SurgeThenDrain update. `Parked` marks an update attempt that its deadline or a stuck pod ended while the Instance kept its pods: nothing drives a parked attempt, OME keeps it on the Instance while the wait for the next attempt runs, and the next one starts over it.

An operation's deadline is its start time plus the component's `lifecycle.instanceReadyTimeout`. OME takes the timeout from the InferenceService, then the runtime, then the operator's settings, where the chart sets `30m`. Left unset everywhere, operations get no deadline, so a stuck Instance waits for you, and the InferenceReplica's `InstanceReadyTimeoutUnconfigured` condition is `True`. [Set Instance readiness deadlines](../../guides/omenative/set-instance-readiness-deadlines.md) shows how to set it.

While something outside the Instance holds an operation, such as a scheduling gate that Kueue sets until it admits the workload, OME stops the clock. When the hold ends, the operation gets a full window again. The operation's `waiting` field names most holds:

| `waiting` | What holds the operation |
| --- | --- |
| `QuotaExceeded` | The API server refused the pods for lack of ResourceQuota. |
| `AdmissionUnavailable` | The API server couldn't reach an admission webhook when OME created or patched the pods. |
| `CapacityProvisioning` | OME withholds a pod until the capacity a provisioner readies for it, such as its [TPU slice](../../guides/omenative/provision-tpu-slices.md), is ready. |
| `Unschedulable` | The scheduler can't place a pod. One of the two [placement waits](#placement-waits). |
| `PodGroupTerminating` | The Instance's PodGroup from an earlier attempt is still being deleted. |
| `NodeUnknown` | A pod that OME must replace is on a node that stopped reporting. One of the two [placement waits](#placement-waits). |
| `Paused` | The rollout is [paused](../../guides/roll-out-changes/pause-and-resume-a-rollout.md). |
| `SourceUnrouted` | Nothing: during a surge, the old Instance left rotation before OME drained it. The clock keeps running. |
| `RetiredReplacementTerminating` | OME's own deletion: a multi-pod surge retired its replacement gang, and the members are still terminating. The source and the replacement both carry it. The clock keeps running. |

A `QuotaExceeded` hold isn't a failure: the Instance is queued behind capacity, not stuck. The attempt keeps its phase and its operation, and OME keeps retrying the create until one completes with no refusal — quota freed up — which ends the hold and re-arms the parked deadline with a full window from that moment. The clock stops from the moment of the refusal itself, which OME records in the operation's `capacityRefusedAt`, so its deadline never fails a quota-blocked Instance — not even a deadline that passed before the hold was recorded. The wait is never a failure, so no revision is charged, and nothing counts toward a [revision hold](#what-ome-does-with-a-failed-instance).

Status keeps the token and that moment, and nothing else — no `lastFailure`, and not the API server's message, which names the namespace's current usage and the pod that lost the race, so it changes with every retried create and would rewrite status for as long as the wait lasts. The message goes to the one Normal `InstanceQuotaBlocked` event OME records on the InferenceService per blocking episode, when the refusal becomes the operation's reported wait: an attempt already waiting on the scheduler or on a node that stopped reporting hears nothing new. The refusals that follow in the same episode record nothing, and the next event comes once a create that goes through ends the episode and a later refusal starts a new one. For a multi-pod Instance, the event waits on the whole gang — `waiting on capacity for all 4 members` — because its pods start together: OME asks the namespace's quotas for room for the whole set before it creates any member, so a gang the quota can take only part of holds nothing while it waits. For the example's engine, scaled to a third Instance whose pod the namespace's ResourceQuota has no room for:

```bash
kubectl get events -n qwen3-0-6b --field-selector reason=InstanceQuotaBlocked \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE     MESSAGE
Normal   OMENative component=engine instance=2 waiting on capacity: pods "qwen3-0-6b-engine-2-default-0" is forbidden: exceeded quota: qwen3-0-6b-quota, requested: requests.nvidia.com/gpu=1, used: requests.nvidia.com/gpu=2, limited: requests.nvidia.com/gpu=2
```

An `AdmissionUnavailable` hold isn't a failure: the attempt keeps its phase and its operation, and OME keeps retrying the write until one goes through admission again, which ends the hold. OME records the wait in the Instance's `lastFailure` under the same `AdmissionUnavailable` reason, with the refused pod and the API server's own message, which names the webhook it couldn't reach, and one `InstanceAdmissionUnavailable` warning event per episode carries that message. The wait blames no revision — no revision can reach a webhook the API server can't — so it never counts toward a [revision hold](#what-ome-does-with-a-failed-instance).

A `CapacityProvisioning` hold withholds the pod itself: OME creates it only once the capacity is ready, so neither the scheduler nor `kubectl get pods` sees it. An Instance's pods start together, so one withheld pod holds the creates of all of them. The Instance's `lastFailure` records the hold under the same `CapacityProvisioning` reason, naming the withheld pod and the provisioner's explanation of what the capacity waits for, which changes only when the state of the capacity does. This wait blames no revision either — a provisioner outside the Instance readies the capacity — so it never counts toward a revision hold. [Provision TPU slices](../../guides/omenative/provision-tpu-slices.md#step-3-watch-the-slice-and-the-pod) watches the wait on a live Instance.

`RetiredReplacementTerminating` is a [SurgeThenDrain](../architecture/omenative-update-strategies.md#surgethendrain) update's report on its own ending. When the update gives up the replacement gang it built — the attempt [failed while the old pods still serve](#what-ome-does-with-a-failed-instance), or the roll target moved off the pair's revision — OME takes the retired members out of rotation and deletes them, and until the last one is gone, both Instances of the pair wait under the token: the source holding its surge, the replacement at its `GangSurgeTargetCleanup` step. The deletion is OME's own, and the pods' delete grace bounds it, so, like `SourceUnrouted`, this wait stops no clock, and nothing escalates while it stands or releases it early. Once the last member is gone, one write ends the pair: it removes the replacement's row and clears the source's operation, the token with them, and a source that kept its pods serves on the revision it runs — the retry backoff then decides when the update tries again, as [What OME does with a failed Instance](#what-ome-does-with-a-failed-instance) says. While the rollout is paused, that ending write doesn't run: the rows keep the token while a retired member stands, then show `Paused`.

### Placement waits

`Unschedulable` and `NodeUnknown` are the two placement waits: the attempt can't go on until every pod it asks for runs on a node that reports. One attempt can pass through both as a single wait. When a pod's node stops reporting, the attempt waits under `NodeUnknown` while the dead node holds the pod's name; once the name is freed and the member rebuilt, the same attempt waits under `Unschedulable` when the scheduler can't place the new pod.

The operation records when that wait began in `operation.placementWaitSince`. OME sets it when a pod name the attempt needs is held by a node that stopped reporting — to that moment or, when another of the attempt's pods is already waiting on the scheduler, to that pod's earlier wait start — and keeps it while the attempt waits for placement, even as the waiting pod changes. A scheduler wait alone records nothing, with one exception: a refused pod that was created behind a queue's scheduling gate. A pod with the `kueue.x-k8s.io/queue-name` label is gated from its creation until its queue admits it, and Kubernetes marks it `PodScheduled` `False` when it creates it; the scheduler's later refusal leaves the condition `False`, so it keeps that time. A labeled pod whose `PodScheduled` time is no later than its creation therefore has no refusal time of its own, and the first pass that sees the refusal records the start.

OME clears the field once every pod the attempt asks for is bound to a node that reports, or when the attempt ends. It also clears it when a pass sees no refusal and no held name, but a pod of the attempt behind a scheduling gate: a queue may evict the attempt's pods, and OME then creates them behind the gate again. Time behind the gate is not a refusal, so the next refusal starts a fresh wait — while a pod still refused beside a gated one keeps the start, so the grace still ends a gang that a queue admitted only in part.

OME measures `unschedulableGracePeriod`, and the shorter window of a [gang held to a full domain](../serving/gang-scheduling.md#a-gang-held-to-a-full-domain-can-fail-sooner), from `placementWaitSince` when it's earlier than the unplaceable pod's own wait, which starts at its `PodScheduled` condition's last transition. The wait belongs to the attempt and spans the members of a gang — a member placed and another then unplaceable is one wait, not two — so the attempt can fail with the reason `Unschedulable` before the pod now refused has waited the grace period on its own. With no `placementWaitSince` recorded, the grace runs from the pod's own transition, as for a pod that was never placed. A queue-gated pod's transition never starts the grace: it may date from the pod's creation behind the gate, so the grace runs from the recorded start, the first refusal OME saw, and the time an attempt spends gated for admission never counts against it. A failed attempt takes its start with it: the member the next attempt rebuilds waits on its own clock.

### Changing the pod template mid-create

A fix you push while an Instance's pods are still being created doesn't wait for the broken create to fail or time out. When the target revision moves while a `Create` operation is still building pods that have never served — the pods of a new Instance, or of one being rebuilt at a revision other than the one it served — OME retires the attempt at once and replaces it with a fresh `Create` pinned to the new revision: a new attempt, whose deadline starts over. Pods the retired attempt already created carry the old revision, so OME deletes them and the fresh attempt creates its own.

The retirement isn't a failure: the retired revision never got the chance to fail. The Instance stays `Creating` with no `lastFailure`, and the retired revision gets no [retry or hold](#what-ome-does-with-a-failed-instance). OME records one Normal `CreateAttemptSuperseded` event on the InferenceService for each Instance it retires, naming both revisions. For the example's Instance 1, retargeted mid-create by a pod template change:

```bash
kubectl get events -n qwen3-0-6b --field-selector reason=CreateAttemptSuperseded \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE     MESSAGE
Normal   OMENative component=engine instance=1 retired the Create attempt pinned to qwen3-0-6b-engine-5f8c3d2a and restarted it at qwen3-0-6b-engine-a41b7e90
```

Not every in-flight create is retired:

- An attempt with every pod built and runtime-ready is one promote away from serving, so OME finishes it instead: the Instance promotes on the revision it was built for, and an [update](../architecture/omenative-update-strategies.md) then rolls it to the new revision without a serving gap.
- The new revision's [retry backoff or hold](#what-ome-does-with-a-failed-instance) gates the restarted attempt exactly as it gates a first attempt at that revision. While the new revision is denied, OME leaves the old attempt in place, rather than tear it down and build nothing.
- A [paused](../../guides/roll-out-changes/pause-and-resume-a-rollout.md) rollout finishes the creates it has committed but starts nothing new, and the replacement is a new attempt: the retirement waits for the unpause.

A `Create` that refills the pods of an Instance at the revision it already served is never retired: those pods belong to a serving Instance, and moving it to a new revision is the [update strategy's](../architecture/omenative-update-strategies.md) business. And a create that already [failed](#when-an-instance-fails) needs no retiring: its next attempt commits to the newest revision when the backoff allows.

## When an Instance fails

OME moves an Instance to `Failed` when an operation can't finish. The chart sets the three limits under `ome.controller.lifecycle`:

| Cause | When it fails the Instance | Setting (chart value) |
| --- | --- | --- |
| Stuck pod | A container waits in a state such as `CrashLoopBackOff` or `ImagePullBackOff`, and its pod is older than the grace period. | `stuckPodGracePeriod` (`60s`) |
| Deadline | The deadline passes before the Instance is ready, as when a large image pulls slowly or the server never passes its readiness checks. | `instanceReadyTimeout` (`30m`) |
| No room | The scheduler can't place a pod, and the attempt has waited for placement longer than the grace period — from `operation.placementWaitSince` when the attempt first waited on a node that stopped reporting or its refused pod was created behind a queue's scheduling gate, else from the pod's own wait: see [Placement waits](#placement-waits). OME treats this as a problem with the cluster, not the revision. | `unschedulableGracePeriod` (`15m`) |
| Rejected pods | The API server rejects the pods as invalid, or because the namespace is being deleted: see [Rejected pod writes](#rejected-pod-writes). | None |
| PodGroup name in use | Another controller holds the PodGroup name the Instance needs. | None |

Without `stuckPodGracePeriod`, only the deadline catches a stuck pod. Without `unschedulableGracePeriod`, an Instance waits for room as long as it takes. OME never fails an Instance whose pods all serve, at the desired count.

OME records the most recent failure in the Instance's `lastFailure`, with the pod, container, reason, exit code and message. That includes a [recycled pod](#terminal-pods-are-recycled) or a restart, and the record stays after the Instance recovers. While an Instance is `Failed`, the InferenceReplica's `Ready` condition has the reason `InstanceFailed`, and `RolloutStalled` is `True` when the failure came during a rollout: see [Conditions](../architecture/deployment-modes.md#conditions).

### Terminal pods are recycled

A pod in a terminal phase — `Failed` or `Succeeded`, like one the kubelet evicted — never runs again, but it still holds one of its Instance's pod names. Every operation that puts pods in place replaces such a pod at once rather than read it as present to the operation's deadline: a create, a restart, and an update on any of its paths — the replacement a [SurgeThenDrain](../architecture/omenative-update-strategies.md#surgethendrain) update builds, a member of a multi-pod surge, the pods a `Drain` step rebuilds, and the pods an `InPlace` step patches, where OME deletes the dead pod and recreates it rather than patch it. The recycle reads only the pods the attempt itself places or patches, so the old pods a surge leaves serving are never deleted by it.

OME records one `TerminalPodRecycled` warning event per recycle. The message names the pods with their phase and reason, the operation and the attempt's recycle count, and a multi-pod surge's event names the replacement's [index](#index), while the count and the `lastFailure` go to the source's row, which owns the update. For the example's Instance 0, whose update's replacement pod the kubelet evicted a second time:

```bash
kubectl get events -n qwen3-0-6b --field-selector reason=TerminalPodRecycled \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE      MESSAGE
Warning   OMENative component=engine instance=0 deleted terminal pod(s) qwen3-0-6b-engine-0-default-1 (Failed/Evicted) for recreate (Update recycle 2)
```

An attempt's first recycle is immediate. Repeats within the same attempt follow the [`updateRetry`](#what-ome-does-with-a-failed-instance) ladder: the next recycle comes one minute after the first with the chart's settings, then twice as long after each, up to the 30-minute `maxDelay`. Without `updateRetry`, nothing paces them, and a new dead pod is recycled as soon as it's seen. Either way, the operation's deadline is the outer bound: past it, nothing is recycled, and the attempt fails as the Deadline row above says.

A [migration](migration-and-transient-scale.md)'s surge is the one exception: it frees a surge pod's name at once only when the pod's node refused to admit it — the kubelet reasons `UnexpectedAdmissionError` and `OutOf` followed by a resource, as in `OutOfpods` — a pod that never ran, refused by the node's own capacity accounting. Any other terminal surge pod waits to the migration's deadline, while the source keeps serving.

### Rejected pod writes

When the API server permanently rejects a write to an Instance's pods — a pod create, an in-place update's patch, or another pod write, such as the patch that moves a pod into or out of rotation — OME fails the Instance at once: the same write would draw the same rejection, so there's no grace period to wait out. The attempt ends where it stands, with the operation cleared and the phase `Failed`, and `lastFailure` records the rejection under one of two reasons:

- `InvalidPodSpec`: the API server ruled the pod object itself invalid, as it rules a pod rendered from a broken template. The revision made the pod what it is, so the rejection counts toward that revision's [retry backoff](#what-ome-does-with-a-failed-instance): OME retries when the backoff allows — each attempt is rejected the same way — then holds the revision until a corrected one replaces it or you [release it](../../guides/roll-out-changes/release-a-held-revision.md).
- `NamespaceTerminating`: the namespace is being deleted, and the API server refuses to create anything in it. No revision can fix that, so none is blamed and nothing counts toward a hold. The deletion is emptying the namespace, the InferenceService included.

OME records one `InstanceRejected` warning event on the InferenceService for each rejection. The message names the pod and the API server's own explanation, and ends by saying whether a revision is charged: `revision {name} held for retry`, or `no revision is blamed`. For the example's Instance 0, whose update pushed a pod template the API server rules invalid:

```bash
kubectl get events -n qwen3-0-6b --field-selector reason=InstanceRejected \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE      MESSAGE
Warning   OMENative component=engine instance=0: apiserver rejected pod qwen3-0-6b-engine-0-default-1 (InvalidPodSpec: Pod "qwen3-0-6b-engine-0-default-1" is invalid: spec.containers[0].resources.limits: Invalid value: "-1": must be greater than or equal to 0); revision qwen3-0-6b-engine-c7b31f28 held for retry
```

An `InvalidPodSpec` rejection charges no revision when the revision didn't make the pod what the API server refused. The replacement in a [migration](migration-and-transient-scale.md) carries node steering its revision never asked for, so its rejection blames nothing. And when the rejected write was rebuilding the revision the Instance already served — a repair [replacing lost pods](#what-ome-does-with-a-failed-instance) — the refusal is the cluster's answer, such as a policy webhook's, not the template's: no revision is charged, the Instance keeps the spent operation, and the message adds that the repair retries the create on its own schedule.

A rejection is the API server's answer about the write, and it's final — unlike the [`AdmissionUnavailable` wait](#operations), where the API server couldn't consult an admission webhook at all, so the attempt keeps its operation and OME keeps retrying the write.

### What OME does with a failed Instance

What happens next depends on the operation that failed:

| Operation that failed | What happens next |
| --- | --- |
| Create, or update of a single-pod Instance | OME clears the operation and retries when the backoff allows. An Instance that already ran the target revision stays `Failed` until its pods are ready, and OME replaces lost ones. One updating from an older revision shows `Ready` between the attempts while its old pods keep serving: see [The phase follows the pods](#the-phase-follows-the-pods). |
| Update of a multi-pod Instance under SurgeThenDrain, the default | While the old pods still serve: OME deletes the replacement Instance, returns the Instance to `Ready` on its old revision, and records a `GangSurgeAbandoned` warning event. The retry backoff decides when the update tries again. Once the replacement has taken over serving, a lost member fails the Instance with the reason `ReplacementLost` instead, and OME rebuilds it at once, not on the backoff: see [A replacement gang lost after the hand-over](../architecture/omenative-update-strategies.md#a-replacement-gang-lost-after-the-hand-over). |
| Restart, or update of a multi-pod Instance under `RecreatePod`, `InPlaceIfPossible` or `InPlaceOnly` | The Instance keeps its operation. OME retries failed updates at once with new pods. A failed restart leaves it `Failed` until its pods are ready, and OME replaces lost ones. |
| Migration | OME ends the migration, removes the replacement and clears the operation on both Instances. See [Migration and transient scale](migration-and-transient-scale.md). |

Replacing lost pods renders the revision the Instance stamps. When that revision's ControllerRevision has been deleted — OME's pruning never removes one an Instance still runs or targets — OME creates nothing, and one `RepairRevisionGone` warning event per attempt names the Instance and the gone revision while the attempt runs to its deadline: see [What a restart does](instance-restart-policy.md#what-a-restart-does).

The chart's `ome.controller.lifecycle.updateRetry` sets the retry backoff. When the revision caused the failure, as with an image that can't be pulled, the revision gets three attempts, the second after one minute and the third after two more. Then OME holds it until a new revision replaces it or you [release it](../../guides/roll-out-changes/release-a-held-revision.md). Without `updateRetry`, the first such failure holds it. A crash loop never counts toward a hold, since a broken node or GPU can cause one too.

When a failure didn't come from the revision, and the attempt's pods all ran on one node, OME steers the next attempt off that node. The moves need `autoMigrate.maxAttempts` in the operator's settings, where the chart allows three for each Instance. A component's `lifecycle.migrationPolicy.mode: Never` turns them off. [When a deadline runs out](../../guides/omenative/set-instance-readiness-deadlines.md#when-a-deadline-runs-out) has the details.

To start a failed Instance over once you've fixed the cause, set the `ome.io/reset-instances` annotation on its InferenceReplica, as [Reset failed Instances](../../guides/omenative/reset-failed-instances.md) describes. The reset clears a [parked](#operations) `Update` attempt, even on an Instance that reads `Updating`, and the operation an Instance kept because [another controller holds its PodGroup name](#when-an-instance-fails). It skips an Instance whose update a multi-pod surge still handles, and one that a migration or a deletion owns.

## Next steps

- [Serve a model on OMENative](../../guides/omenative/serve-a-model-on-omenative.md): run an InferenceService on OMENative and check its Instances.
- [OMENative overview](overview.md): what OMENative manages for a component.
- [Instance restart policy](instance-restart-policy.md): when OME restarts a whole Instance.
- [Migration and transient scale](migration-and-transient-scale.md): move an Instance to other nodes, or add Instances for a while.
- [OMENative update strategies](../architecture/omenative-update-strategies.md): how an update replaces an Instance's pods.
- [Set Instance readiness deadlines](../../guides/omenative/set-instance-readiness-deadlines.md): bound how long an operation may take.
- [Reset failed Instances](../../guides/omenative/reset-failed-instances.md): start failed Instances over.
