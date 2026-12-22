---
title: Instance restart policy
description: "Choose whether OMENative repairs only a failed pod or rebuilds its whole Instance, and see how a restart runs."
since: v1.3
---

When a pod of a ready [Instance](instances.md) fails, its component's `lifecycle.restartPolicy` decides what OME repairs: only that pod, or the whole Instance. By default, OME rebuilds a multi-pod Instance whole, so that a leader and its workers come back as one group. For a single-pod Instance, it repairs only the failed pod. Only [OMENative](overview.md) components read the field.

## The two policies

| Policy | When a pod of a `Ready` Instance fails | Default for |
| --- | --- | --- |
| `None` | OME repairs only that pod: it replaces a pod that's deleted or `Failed`. | Single-pod Instances, including routers |
| `RecreateInstanceOnPodRestart` | OME drains and deletes all the Instance's pods, then creates them again at the next incarnation. | Multi-pod Instances |

The policy is separate from the pod's own `restartPolicy`, which is `Always` by default, so the kubelet restarts a crashed container in place under either policy.

The pods of a multi-pod Instance run one copy of the model as a single process group, and a restart of any of them breaks the group. A single-pod Instance has no group to break, and a restart in place is the quicker repair.

Set `RecreateInstanceOnPodRestart` on a single-pod component when a crashed engine should start over in a new pod, which runs its init containers again and gets fresh `emptyDir` volumes. Set `None` on a multi-pod component only if its engine can take a restarted or replaced pod back into a running group.

## Set the policy

The engine in [Serve a model on OMENative](../../guides/omenative/serve-a-model-on-omenative.md) has one pod, so its default policy is `None`. This version of the guide's InferenceService rebuilds the engine's Instance in a new pod when its container restarts after the Instance is ready:

```yaml title="qwen3-0-6b-native.yaml"
apiVersion: ome.io/v1beta1
kind: InferenceService
metadata:
  name: qwen3-0-6b
  namespace: qwen3-native
spec:
  deploymentMode: OMENative
  model:
    name: qwen3-0-6b
  runtime:
    name: srt-qwen3-0-6b
  engine:
    minReplicas: 1
    maxReplicas: 1
    lifecycle:
      restartPolicy: RecreateInstanceOnPodRestart
```

If you still run the guide's InferenceService, apply the file:

```bash
kubectl apply -f qwen3-0-6b-native.yaml
```

```output
inferenceservice.ome.io/qwen3-0-6b configured
```

Changing the policy doesn't start a rollout. OME uses the new value from then on, and a restart already under way still finishes.

OME takes `lifecycle.restartPolicy` from the first of these that has one:

1. The component in the InferenceService: `spec.engine`, `spec.decoder`, `spec.encoder` or `spec.router`.
2. The component's config in the serving runtime: `spec.engineConfig`, `spec.decoderConfig`, `spec.encoderConfig` or `spec.routerConfig`.
3. The default for the Instance's shape, from the table above.

There's no cluster-wide setting. A runtime sets the policy for the InferenceServices that use it and don't set their own:

```yaml
spec:
  engineConfig:
    lifecycle:
      restartPolicy: None
```

[LifecycleSpec](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-LifecycleSpec) lists the other lifecycle fields.

## Choose a policy per component

Each component takes its own policy. This prefill-decode InferenceService serves `llama-3-2-1b-instruct` with the runtime `srt-llama-3-2-1b-instruct-pd`, both from OME's catalog. The runtime needs a GPU node with RDMA networking for each engine and decoder pod: see [PD mode](../../reference/operate-ome/ome-serving-values.md#pd-mode).

```yaml title="llama-pd.yaml"
apiVersion: ome.io/v1beta1
kind: InferenceService
metadata:
  name: llama-pd
  namespace: llama-demo
spec:
  deploymentMode: OMENative
  model:
    name: llama-3-2-1b-instruct
  runtime:
    name: srt-llama-3-2-1b-instruct-pd
  engine:
    minReplicas: 2
    maxReplicas: 2
    lifecycle:
      restartPolicy: RecreateInstanceOnPodRestart
      updateStrategy:
        type: SurgeThenDrain
        rollingUpdate:
          maxUnavailable: 1
  decoder:
    minReplicas: 1
    maxReplicas: 1
    lifecycle:
      restartPolicy: None
  router:
    minReplicas: 1
    maxReplicas: 1
```

- The engine runs prefill. When a pod of a ready prefill Instance fails, OME rebuilds the Instance in a new pod. `maxUnavailable: 1` keeps the `EngineReady` condition `True` while no more than one Instance is out of service: see [Observe a restart](#observe-a-restart).
- The decoder states its default, `None`, which also overrides any value in the runtime. OME repairs only the decoder pod that fails.
- The router keeps its default, `None`.

## What triggers a restart

Under `RecreateInstanceOnPodRestart`, OME restarts a `Ready` Instance when:

- The main container of one of its pods, `ome-container`, restarts. Restarts of sidecars and init containers don't count.
- One of its pods is in phase `Failed`.
- It has fewer pods than it needs, for example because a pod was deleted or evicted.

So by default, a node drain that evicts one pod of a multi-pod Instance rebuilds the whole Instance: see [Configure pod disruption budgets](../../guides/deploy-models/configure-pod-disruption-budgets.md).

Before an Instance is `Ready`, a crashing container is part of an ordinary start, and the Instance's [readiness deadline](../../guides/omenative/set-instance-readiness-deadlines.md) decides when it fails.

## The crash-loop repair

Some pod states, such as `CrashLoopBackOff` and `ImagePullBackOff`, [don't clear on their own](../../guides/omenative/set-instance-readiness-deadlines.md#when-a-deadline-runs-out). When a pod of a `Ready` Instance is in one of them and is older than the stuck-pod grace period, OME restarts the whole Instance, under either policy. Its `RestartTriggered` event says the pod is `wedged in <reason> past the stuck-pod grace`.

The ome-resources chart sets the grace period, `ome.controller.lifecycle.stuckPodGracePeriod`, to `60s`. Without the setting, the repair is off.

The chart also sets `ome.controller.lifecycle.repairBatchSize`, to `10`: how many of these repairs OME opens per component in one reconcile pass. The bound counts Instances, so a leader and its workers count as one. Only a fresh crash-loop repair counts against it: a repair that's already running, a restart that the policy starts and the replacement of pods that are already gone don't count, and don't wait. Instances past the bound are repaired on the following passes, with no `RepairHeld` event while they wait. Without the setting, OME opens every repair in one pass. The manager reads the value once, when it starts, and won't start on zero or a negative value, so change it with a Helm upgrade, as [Change ConfigMap settings](../../guides/operate-ome/configure-the-controller.md#tune-the-config-cache) describes.

!!! warning "Repairs can still take a whole component down"
    One cause can wedge every Instance of a component at once. The repair batch only staggers the rebuilds: repairs opened on an earlier pass don't count against it, so each pass opens more while the first ones still run, and the whole component can soon be rebuilding at once. For an Instance whose pods no longer serve, a rebuild costs nothing: the Instance is already out of service, and the rebuild is its way back. But a multi-pod Instance can still serve through its leader while a worker is wedged, and its repair takes a serving Instance offline. To bound how many of them rebuild at a time, set `maxUnavailable` in the component's `lifecycle.updateStrategy.rollingUpdate`.

`maxUnavailable` holds only a repair that takes a serving Instance offline: at `maxUnavailable: 1`, such a repair starts only while no other Instance of the component is restarting or out of service for an update. A repair of an Instance whose pods serve nothing starts without waiting, and no repair waits for its [rollout group](../rollouts-and-traffic/rollout-groups.md): a wedged Instance is already out of the group's serving count, so holding its repair would only prolong the outage it ends. When `maxUnavailable` keeps a component from opening any repair in a pass, a `RepairHeld` warning event names the Instance that waits and the budget. Restarts that the policy starts don't wait for `maxUnavailable`. Repairs honor it under every update strategy, `SurgeThenDrain` included.

## What a restart does

OME sets the Instance's phase to `Restarting`. It takes the pods out of the Service, deletes them once the Service stops routing to them, and creates them again on the same revision, one [incarnation](instances.md#incarnation) higher — unless a rollout moves the component's target revision while the repair runs: see [Changing the pod template mid-restart](#changing-the-pod-template-mid-restart). Once the new pods are ready and have passed the component's [minReadySeconds](../../guides/roll-out-changes/pace-rollouts-with-min-ready-seconds.md), the Instance is `Ready` again.

When the Instance has more than one pod, the delete bounds each old pod's termination grace with the operator's `lifecycle.gangRestartGracePeriod`, which the ome-resources chart sets to `30s`. The restart has already taken the old pods out of traffic, and a gang that lost a member can't finish the requests it holds, so each pod's own `terminationGracePeriodSeconds` would only keep the rebuilt pods, which reuse their names, waiting. An old pod keeps its own grace when:

- its own grace is no longer than the bound;
- the Instance has one pod: the bound never applies to a single-pod restart;
- the setting is absent. OME has no built-in value: without one, every old pod keeps its own grace.

The setting is cluster-wide, in the `lifecycle` entry of the `inferenceservice-config` ConfigMap, which the chart writes from `ome.controller.lifecycle.gangRestartGracePeriod`. It takes a duration, and a fraction of a second counts as a whole second. It isn't a field of the component's `lifecycle` block: the component's [`leaderGoneGracePeriod`](../../guides/omenative/serve-a-multi-node-model.md#bound-worker-termination-once-the-leader-is-gone) is separate — it shortens a still-terminating worker once its Instance's leader pod is gone, however the Instance comes down, while this bound acts once, at the restart's deletes.

The old pods' logs go with them. When a pod failed, the Instance's [`lastFailure`](instances.md#when-an-instance-fails) keeps its container, reason, exit code and time, even after the Instance is `Ready` again.

A restart has until the Instance readiness timeout to get its new pods serving: the component's `lifecycle.instanceReadyTimeout`, or `30m` with the ome-resources chart. When the time runs out, or a new pod stays stuck past the stuck-pod grace period, the Instance becomes `Failed`. OME keeps a `Failed` Instance and its pods for you to inspect until you [reset it](../../guides/omenative/reset-failed-instances.md) or a new revision reaches it — except when the restart failed on a cause the kubelet retries in place, which ends on its own once you fix what the pods wait for: see [Failures the kubelet retries in place](#failures-the-kubelet-retries-in-place).

The new pods render from the ControllerRevision that stores the Instance's revision; only the component's current revision renders without one, straight from the InferenceService and its runtime. [Revision pruning](../../reference/api/labels-and-annotations.md#omenative-operations) never deletes a revision an Instance still runs or targets, but when something else has deleted that ControllerRevision, the rebuild creates nothing: a pod rendered from the current template under the missing revision's label would be routed, counted and drained as one revision while running another. One `RepairRevisionGone` warning event per attempt names the Instance and the gone revision, and the attempt runs to the readiness timeout above. From `Failed`, the rollout replaces the pods at the component's current revision, which needs no stored ControllerRevision.

### Changing the pod template mid-restart

A fix you push while an Instance restarts doesn't wait for the repair to finish on the revision it's rebuilding, just as it doesn't wait for [an in-flight create](instances.md#changing-the-pod-template-mid-create). When a rollout moves the component's target revision off the one an open repair rebuilds, what happens depends on how far the rebuild got:

- **No new pod exists yet.** The rebuild creates its pods at the new revision directly. The Instance was serving nothing, so the repair is also the pass that puts it on the new revision, and no pod set is torn down for the move.
- **The rebuilt pods exist, but the set is short of serving**: a member is still missing, or a pod isn't runtime-ready. OME replaces the set rather than finish it on a revision the rollout has dropped. The incarnation moves one higher again, the just-built pods become an old set that the repair drains and deletes, and the next rebuild renders the new revision, with the readiness timeout above starting over. OME records one Normal `RestartRetargeted` event for each set it replaces, naming the revision the set was built on and the one that replaces it.
- **The set is complete and every pod is runtime-ready**: one promote from serving. OME keeps it. The Instance promotes to `Ready` on the revision it was rebuilt on, and an [update](../architecture/omenative-update-strategies.md) then replaces it at the new revision from `Ready`, under the component's [rollingUpdate pacing](../architecture/omenative-update-strategies.md#pacing-with-rollingupdate).

In all three cases it stays the one restart on record, with no new `RestartTriggered` event, and the replacement isn't a failure: the dropped revision never got the chance to fail. After a fix pushed while a restart's new pod was still starting, list the replacements:

```bash
kubectl get events -n qwen3-native --field-selector reason=RestartRetargeted \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE     MESSAGE
Normal   OMENative component=engine instance=0 restart replaces the pod set built on qwen3-0-6b-engine-5f8c3d2a at qwen3-0-6b-engine-a41b7e90 (incarnation=3)
```

The repair finishes on the revision it carries — and a rebuild that hasn't created a pod yet keeps rendering the revision the Instance ran — while the rollout can't take the Instance:

- The rollout is [paused](../../guides/roll-out-changes/pause-and-resume-a-rollout.md): repairs go on, on the revision they carry.
- The new revision is [held](../../guides/roll-out-changes/release-a-held-revision.md) after failing its attempts. A new revision that's only waiting out its [retry backoff](instances.md#what-ome-does-with-a-failed-instance) doesn't keep the set.
- The update strategy's `partition`, or a [canary](../../reference/rollouts/canary-progression.md) step, holds the Instance on the revision it runs. The rollout takes it once the hold clears.

### Failures the kubelet retries in place

Four failure reasons name something only the pod template can supply — its image or its configuration — and the kubelet keeps retrying them on the pod it already has:

- `ImagePullBackOff` and `ErrImagePull`: the image can't be pulled, such as a tag that isn't in the registry.
- `InvalidImageName`: the image reference doesn't parse, so there's nothing to pull.
- `CreateContainerConfigError`: the container's configuration can't be put together, such as a ConfigMap key or Secret the pod names that doesn't exist.

When a restart parks `Failed` on one of these reasons, OME never rebuilds its pods: a fresh pod set would stop on the same cause identically, so the retry schedule that re-arms other failed repairs — the operator's `lifecycle.updateRetry` setting — owes this park no attempt, however many it allows. The pods stay where the kubelet retries them, the Instance keeps the restart, and OME appends `waiting for the configuration or image the pod needs; the kubelet retries in place` to the failure's message in the Instance's [`lastFailure`](instances.md#when-an-instance-fails). One `RepairWaitingOnWorkload` warning event per parked attempt says what the park waits for:

```bash
kubectl get events -n qwen3-native --field-selector reason=RepairWaitingOnWorkload \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE      MESSAGE
Warning   OMENative component=engine instance=0 repair parked at Failed on pod qwen3-0-6b-engine-0-default-0 container ome-container stuck (ImagePullBackOff): waiting for the configuration or image the pod needs; the kubelet retries in place, and the Instance resumes on its own once the pod starts
```

The fix ends the park. Push the missing tag, or create the key the pods name, and the kubelet starts the parked pods where they are. The restart resumes with the same pods at the same incarnation — no new `RestartTriggered` event — and completes like any other: once the pods are ready and have passed the component's minReadySeconds, the Instance is `Ready` again, with the `RestartCompleted` event. You don't [reset the Instance](../../guides/omenative/reset-failed-instances.md), and you don't need a new revision — though a reset or a new revision still replaces the pods.

This park holds a pod the kubelet can retry. A repair whose rebuild create the API server refused parks with no pod at all — the create made none — and isn't held this way: the repair retries the create on its own schedule, as [Rejected pod writes](instances.md#rejected-pod-writes) describes.

## Observe a restart

OME records a restart's events on the InferenceService:

| Event | Type | When |
| --- | --- | --- |
| `RestartTriggered` | Warning | A restart starts. The message names the Instance, the trigger and the new incarnation. |
| `RestartRetargeted` | Normal | A rollout moved the component's target revision while the rebuilt pods were still starting, so the restart replaces them at the new revision: see [Changing the pod template mid-restart](#changing-the-pod-template-mid-restart). |
| `RestartCompleted` | Normal | The Instance is `Ready` again. |
| `RepairHeld` | Warning | A crash-loop repair that takes a serving Instance offline waits for `maxUnavailable`. |
| `RepairRevisionGone` | Warning | A rebuild's revision has no ControllerRevision left, so OME creates no pods while the attempt runs to its deadline. Once per attempt. |
| `RepairWaitingOnWorkload` | Warning | The restart parked `Failed` on a cause the kubelet retries in place, so OME never rebuilds it, and the Instance resumes on its own once the cause is fixed: see [Failures the kubelet retries in place](#failures-the-kubelet-retries-in-place). Once per parked attempt. |
| `FoundOrphan` | Warning | A pod without the `ome.io/instance-incarnation` label holds up the restart until the pod is gone. |
| `InstanceFailed` | Warning | The restart ran out of time, or a new pod stayed stuck, and the Instance is `Failed`. |

For example, after the engine's container is killed for running out of memory, list the restarts:

```bash
kubectl get events -n qwen3-native --field-selector reason=RestartTriggered \
  -o custom-columns=KIND:.involvedObject.kind,NAME:.involvedObject.name,MESSAGE:.message
```

```output
KIND               NAME         MESSAGE
InferenceService   qwen3-0-6b   OMENative component=engine instance=0 restart triggered: pod qwen3-0-6b-engine-0-default-0 container ome-container restarted after Ready: OOMKilled (exit 137) (incarnation=2)
```

[kubectl ome instance](../../reference/kubectl-ome/instance.md) shows the restart too. In the output of `kubectl ome instance list qwen3-0-6b -n qwen3-native`, `PHASE` is `Restarting` and `IDX/INC` shows the new incarnation, such as `0/2`. The `kubectl ome instance status` command adds the operation, the last failure and each pod's restarts.

By default, while an engine Instance restarts, the InferenceService's `EngineReady` condition is `False`, with the reason `InsufficientAvailable`. With `maxUnavailable` set, it stays `True`, with `MinimumAvailable`, while no more than that many Instances are out of service: see [Conditions](../architecture/deployment-modes.md#conditions).

## Updates, migrations and pauses

| Case | What happens |
| --- | --- |
| A change to the pod template, such as a new image | It rolls out under the [update strategy](../architecture/omenative-update-strategies.md), not the restart policy. An Instance that's already restarting follows it: see [Changing the pod template mid-restart](#changing-the-pod-template-mid-restart). |
| An Instance that's being migrated | Its [migration](migration-and-transient-scale.md) handles it, not the restart policy. |
| A paused InferenceService | At `ome.io/rollout-paused: true`, repairs go on, but under `None`, OME holds off creating missing pods until you resume. At `freeze`, no repair starts. See [What a pause holds](../../guides/roll-out-changes/pause-and-resume-a-rollout.md#what-a-pause-holds). |

## Next steps

- [Instances](instances.md): phases, incarnations and `lastFailure`.
- [Set Instance readiness deadlines](../../guides/omenative/set-instance-readiness-deadlines.md): decide when a slow or stuck Instance fails.
- [Reset failed Instances](../../guides/omenative/reset-failed-instances.md): start over Instances that OME marked `Failed`.
- [OMENative update strategies](../architecture/omenative-update-strategies.md): how a change to the pod template replaces an Instance's pods.
- [Serve a multi-node model](../../guides/omenative/serve-a-multi-node-model.md): run a multi-pod engine, which OME rebuilds whole by default.
