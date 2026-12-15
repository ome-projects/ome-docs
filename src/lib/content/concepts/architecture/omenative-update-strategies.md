---
title: OMENative update strategies
description: "Choose how an OMENative rollout replaces an Instance's pods, by starting new ones first, recreating them or updating them in place, and pace it with partition, maxSurge and maxUnavailable."
since: v1.3
---

When the pod template of an [OMENative](../omenative/overview.md) component changes, OME records a new [revision](deployment-modes.md#what-ome-creates) and moves each of the component's [Instances](../omenative/instances.md) onto it. The component's `lifecycle.updateStrategy` sets how OME replaces an Instance's pods, and how many Instances move at once. By default, the new pods come up and serve before the old ones drain, even for a leader and its workers.

A new image in the [InferenceService](../serving/inference-services.md) changes the pod template. So can an edit to its [serving runtime](../runtimes/serving-runtimes.md), unless the InferenceService [pins the runtime](../runtimes/runtime-revisions.md). A multi-node component's `worker.size` is part of the revision too: see [Changing the worker count](#changing-the-worker-count). A RawDeployment component uses `deploymentStrategy` instead, and [rollout groups](../rollouts-and-traffic/rollout-groups.md) in `spec.rollout` coordinate several components.

## The four strategies

Set the type in the component's `lifecycle.updateStrategy`, for example `spec.engine.lifecycle.updateStrategy.type`. [UpdateStrategy](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-UpdateStrategy) lists every field.

| Strategy | How OME replaces an Instance's pods | Choose it when |
| --- | --- | --- |
| `SurgeThenDrain` | The default. Starts new pods next to the old ones, and drains the old pods once the new ones are ready. The Instance keeps serving. | The cluster has spare accelerators for the extra pods. |
| `RecreatePod` | Drains and deletes the old pods, then creates new ones. The Instance serves nothing until they're ready. | The cluster has no room for extra pods. |
| `InPlaceIfPossible` | Changes the images in a single-pod Instance's running pod, which leaves rotation while its containers restart. Recreates the pods for any other change. | Most changes are image updates, and the cluster has no room for extra pods. |
| `InPlaceOnly` | Changes the images in a single-pod Instance's running pod, as `InPlaceIfPossible` does. Refuses any other change. | Single-pod Instances must keep their node and `emptyDir` volumes, and you'd rather stop the rollout than recreate a pod. |

A multi-pod Instance always moves as a whole. A change to its worker pods alone rolls the leader too, and the in-place strategies recreate its pods.

This version of the InferenceService from [Opt in to OMENative](deployment-modes.md#opt-in-to-omenative) runs two engine Instances and updates them in place when it can:

```yaml title="isvc.yaml"
apiVersion: ome.io/v1beta1
kind: InferenceService
metadata:
  name: llama-3-2-3b-instruct
  namespace: llama-demo
spec:
  deploymentMode: OMENative
  model:
    name: llama-3-2-3b-instruct
  runtime:
    name: srt-llama-3-2-3b-instruct
  engine:
    minReplicas: 2
    maxReplicas: 2
    lifecycle:
      updateStrategy:
        type: InPlaceIfPossible
```

Apply the file:

```bash
kubectl apply -f isvc.yaml
```

```output
inferenceservice.ome.io/llama-3-2-3b-instruct configured
```

Changing the strategy doesn't start a rollout. Instance updates that start after the change use it.

### SurgeThenDrain

For a single-pod Instance, the new pod takes the Instance's other ordinal: `llama-3-2-3b-instruct-engine-0-default-1` replaces `llama-3-2-3b-instruct-engine-0-default-0`. If the new pod fails, the old one keeps serving while OME tries the update again. For a leader and its workers, OME starts a whole replacement Instance at a new [index](../omenative/instances.md#index), so the indices can have gaps. If the replacement fails while the old Instance still serves, OME deletes it, records a `GangSurgeAbandoned` warning event, and the old Instance keeps serving; once the replacement has taken over, a lost member is rebuilt at once instead: see [A replacement gang lost after the hand-over](#a-replacement-gang-lost-after-the-hand-over). For what a further change does to a surge that's still in flight, see [Changing the pod template mid-surge](#changing-the-pod-template-mid-surge).

When OME drains the old pods, their `preStop` hook and `terminationGracePeriodSeconds` cover the requests they're still serving. The update isn't finished, and the Instance's surge slot isn't free, until the drained pods are gone, so a long grace period can make the next Instance wait. Pods that no update owns hold slots of their own: see [Extra pods hold surge slots](#extra-pods-hold-surge-slots).

While the extra pods can't be scheduled, the old pods keep serving. After [`unschedulableGracePeriod`](../../guides/omenative/set-instance-readiness-deadlines.md), 15 minutes with the chart, OME fails the update and tries it again later.

### A replacement gang lost after the hand-over

For a leader and its workers, the hand-over is the same point of no return as for a single pod: the replacement Instance's pods have taken over serving, and OME has taken the old Instance's pods out of rotation to drain them. If the replacement then loses a pod — its node died, or something deleted a worker — the Instance doesn't return to its old revision: the old pods stay out of rotation, so the Instance has nothing to fall back on. OME rebuilds the replacement at once rather than pacing the rebuild with the [retry backoff](../omenative/instances.md#what-ome-does-with-a-failed-instance) that spaces other failed updates:

1. The pass that sees the loss ends the attempt. The Instance goes `Failed` with an `InstanceFailed` warning event, and its `lastFailure` records the reason `ReplacementLost` and a message such as `replacement gang (surge-index=2) lost 1 of 3 member(s) after it took over serving`. The loss counts as one of the revision's attempts, like any failed update.
2. The next pass recreates the lost pods, with the backoff still running, and the Instance returns to `Updating` with the retry counted and a fresh `lifecycle.instanceReadyTimeout` deadline. The rebuilt replacement finishes the update as the attempt before it would have.

The rebuild records a Normal `GangSurgeRebuilt` event. For an engine Instance whose replacement — a leader and two workers — lost one pod:

```bash
kubectl get events -n llama-demo --field-selector reason=GangSurgeRebuilt \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE     MESSAGE
Normal   OMENative component=engine instance=0 rebuilt 1 of 3 member(s) of the replacement gang (surge-index=2) at revision llama-3-2-3b-instruct-engine-7b4c2e19; retry 1 under a fresh deadline
```

A missing pod OME removed itself, because the pod had ended, isn't a loss: OME recreates it under the attempt as it stands, and it counts toward nothing.

When the loss uses up the revision's attempts, three with the chart, there's no attempt left to rebuild under. OME deletes what's left of the replacement and leaves the Instance `Failed` with no operation, with a `GangSurgeHeld` warning event that ends `the Instance stays Failed until a corrected revision or a reset`: change the pod template, [release the revision](../../guides/roll-out-changes/release-a-held-revision.md) or [reset the Instance](../../guides/omenative/reset-failed-instances.md). And OME rebuilds nothing for a revision that a further change withdrew mid-surge: see [Changing the pod template mid-surge](#changing-the-pod-template-mid-surge).

### In-place updates

When only the images of regular containers change, `InPlaceIfPossible` and `InPlaceOnly` update a single-pod Instance in place. OME takes the pod out of rotation, sets the new images, and puts the pod back once its restarted containers are ready. The pod keeps its name, its node and its `emptyDir` volumes. For any other change, such as an environment variable, a resource request or an init container's image, `InPlaceIfPossible` recreates the pods. For what a further change does to an update that's already patching, see [An in-place update kept for pairing](#an-in-place-update-kept-for-pairing).

A label that you add to the pod template reaches the pod only when OME recreates it. With `inPlaceUpdateStrategy.markNotReadyDuringLifecycle: false`, the pod stays in rotation while its containers restart, so requests to it can fail. See [InPlaceUpdateStrategy](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-InPlaceUpdateStrategy). Before the patch, OME removes what a failed surge left at the Instance's other ordinal: see [The extra pod from a failed surge](#the-extra-pod-from-a-failed-surge).

`InPlaceOnly` refuses any other change. The Instance stays on its old revision, the rollout stalls, and OME records an `InPlaceUpdateNotPossible` warning event on the InferenceService. For example, after you change an environment variable of an engine that runs `InPlaceOnly`, list the refusals:

```bash
kubectl get events -n llama-demo --field-selector reason=InPlaceUpdateNotPossible \
  -o custom-columns=KIND:.involvedObject.kind,NAME:.involvedObject.name,MESSAGE:.message
```

```output
KIND               NAME                    MESSAGE
InferenceService   llama-3-2-3b-instruct   OMENative component=engine instance=0 rejected update: InPlaceOnly strategy but diff exceeds container images
```

To go ahead, change the type, for example to `InPlaceIfPossible`, or undo the change.

### The extra pod from a failed surge

A failed [SurgeThenDrain](#surgethendrain) attempt can leave its replacement running at the Instance's other ordinal: [a live extra pod](#extra-pods-hold-surge-slots) built for the revision that failed, perhaps with a readiness probe or environment the pod template no longer has. When the strategy has [changed to an in-place one](#changing-the-strategy-mid-rollout) by the Instance's next update, no surge start comes to evict that pod, so the in-place update removes it itself. After it records `InPlaceUpdateStarted`, and before it touches the serving pod, OME deletes the pod at the other ordinal when that pod is not Ready and never served. There's nothing to drain, so the delete uses the chart's `ome.controller.lifecycle.abandonedReplacementGracePeriod`, 30 seconds, instead of the pod's own `terminationGracePeriodSeconds`.

The delete records a Normal `ExtraPodRemovalRequested` event on the InferenceService, and the update then waits for the pod to finish terminating before it patches the serving pod. The serving pod isn't out of rotation yet, so the Instance keeps serving through the wait. For an engine that moved to `InPlaceIfPossible` after a failed surge, its Instance 0 serving at ordinal 0, list the waits:

```bash
kubectl get events -n llama-demo --field-selector reason=ExtraPodRemovalRequested \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE     MESSAGE
Normal   Wait for extra pod llama-3-2-3b-instruct-engine-0-default-1 to finish terminating. OME will then update the serving pod to revision llama-3-2-3b-instruct-engine-7b4c2e19.
```

Only a pod that never served is deleted this way. An extra pod that is Ready, or that has served, isn't deleted: the update drains and patches it in place beside the serving pod, under the usual policy. And an extra pod that's already terminating holds the update the same way, whatever its state: the patch starts once the pod is gone.

## Pacing with rollingUpdate

`lifecycle.updateStrategy.rollingUpdate` limits how many Instances move at once, and can hold some on the old revision:

```yaml
spec:
  engine:
    lifecycle:
      updateStrategy:
        type: InPlaceIfPossible
        rollingUpdate:
          partition: 1
          maxUnavailable: 1
```

| Field | What it does | Default with the chart |
| --- | --- | --- |
| `maxSurge` | Read by `SurgeThenDrain`: how many Instances can have extra pods at once. Pods still draining, or left over from a failed attempt, [hold slots too](#extra-pods-hold-surge-slots). | `25%` |
| `maxUnavailable` | Read by the other strategies: how many Instances can be out of service at once. Under any strategy, it also caps [crash-loop repairs](../omenative/instance-restart-policy.md#the-crash-loop-repair). | `25%`, or none with `SurgeThenDrain` |
| `partition` | How many Instances stay on the old revision, lowest indices first, so you can try a change on the others. | None |
| `lifecycle.minReadySeconds` | How long a new pod must stay ready before it counts as available, and before `SurgeThenDrain` drains the old pod. See [Pace rollouts with minReadySeconds](../../guides/roll-out-changes/pace-rollouts-with-min-ready-seconds.md). | None |

A budget is a whole number, or a percentage of the component's Instances rounded up: `25%` of two Instances is one. When nothing sets the budget that the strategy reads, every Instance can move at once, and with `RecreatePod` that takes the whole component offline. A [manifest install](../../guides/operate-ome/move-to-the-helm-charts.md) sets no default budgets, so set them in the InferenceService or the runtime. In a [rollout group](../rollouts-and-traffic/rollout-groups.md), the group's limits apply too, and a canary's current step replaces your `partition`. See [RollingUpdate](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-RollingUpdate).

!!! warning "A zero budget stalls the rollout"
    When the budget that the strategy reads is `0`, as with `maxUnavailable: 0` and `InPlaceIfPossible`, no Instance moves. The admission webhook rejects an InferenceService that sets both budgets to `0`, but a zero on just one of them, or in the runtime, gets through.

With the settings above and two Instances, the next change to the pod template moves one Instance and holds the other. Once the moved Instance is ready, the component's [InferenceReplica](../omenative/overview.md#how-omenative-runs-a-component), which OME writes from the InferenceService, reports `Staged` in its `Ready` condition:

```bash
kubectl get inferencereplica llama-3-2-3b-instruct-engine -n llama-demo \
  -o jsonpath='{.status.conditions[?(@.type=="Ready")].message}'
```

```output
Staged at partition 1: 1/2 Instances on llama-3-2-3b-instruct-engine-7b4c2e19, 1 held on the prior revision
```

To finish the rollout, set `partition` to `0` or remove it. See [Conditions](deployment-modes.md#conditions).

## Where the defaults come from

OME fills in each field of a component's update strategy from the first of these that sets it:

1. The component in the InferenceService, such as `spec.engine.lifecycle.updateStrategy`.
2. The runtime's `engineConfig`, `decoderConfig`, `encoderConfig` or `routerConfig`, such as `spec.engineConfig.lifecycle.updateStrategy`. OME merges it field by field, so an InferenceService that sets only the type keeps the runtime's budgets.
3. The operator default for the component, from the chart's `ome.controller.updateStrategy`. It covers `type`, `maxSurge` and `maxUnavailable`.
4. `SurgeThenDrain` for the type.

To give every InferenceService that uses a runtime the same strategy, set it in the runtime:

```yaml
spec:
  engineConfig:
    lifecycle:
      updateStrategy:
        type: RecreatePod
        rollingUpdate:
          maxUnavailable: 1
```

The `ome-resources` chart sets these defaults for the `engine`, and the same ones for the `router`, `decoder` and `encoder`:

```yaml title="values.yaml"
ome:
  controller:
    updateStrategy:
      engine:
        type: SurgeThenDrain
        maxSurge: 25%
        maxUnavailable: 25%
```

OME fills in only the budget that the strategy reads. The InferenceService in [The four strategies](#the-four-strategies) sets only the type, so its engine gets `maxUnavailable` from the chart:

```bash
kubectl get inferencereplica llama-3-2-3b-instruct-engine -n llama-demo \
  -o jsonpath='{.spec.lifecycle.updateStrategy}'
```

```output
{"rollingUpdate":{"maxUnavailable":"25%"},"type":"InPlaceIfPossible"}
```

An invalid default, such as a zero budget, stops the manager from starting. See [The manager rollout doesn't finish](../../guides/operate-ome/configure-the-controller.md#the-manager-rollout-doesnt-finish).

OME keeps the revisions that a component uses and, with the chart, its 10 most recent other revisions. The chart's `ome.controller.lifecycle.revisionHistoryLimit` sets that number, and the InferenceService's `ome.io/revision-history-limit` annotation overrides it. With neither set, OME keeps every revision.

## When a rollout doesn't move

While no Instance of a component can move, the component's rollout hold names the gate that stops it. For an engine that runs `InPlaceIfPossible` with `maxUnavailable: 0`:

```bash
kubectl get inferenceservice llama-3-2-3b-instruct -n llama-demo \
  -o jsonpath='{.status.components.engine.lifecycle.rolloutHold}'
```

```output
{"gate":"Budget","reason":"per-Component unavailability budget 0 exhausted (would become 1)","since":"2026-09-27T08:14:02Z","target":"llama-3-2-3b-instruct-engine-7b4c2e19"}
```

| What you see | Cause | What to do |
| --- | --- | --- |
| Gate `Budget` | The budget that the strategy reads is `0`, or other Instances already use it up. Under `SurgeThenDrain`, Terminating and leftover pods hold slots too. | Raise that budget. When the reason names a pod, [wait for its slot](#extra-pods-hold-surge-slots) instead. |
| New pods stay `Pending` | The cluster has no room for the extra pods of a [SurgeThenDrain](#surgethendrain) update. | Free capacity, or switch to `RecreatePod`. |
| `InPlaceUpdateNotPossible` events | `InPlaceOnly` refused a change beyond container images. | Change the type, or undo the change. |
| `ExtraPodRemovalRequested` events | An in-place update deleted [a failed surge's extra pod](#the-extra-pod-from-a-failed-surge) and waits for its termination before it patches the serving pod. | Wait. The old pod keeps serving, and the update goes on once the extra pod is gone. |
| Gate `RetryBlock` | An update failed, for example because a leader and its workers weren't ready within `lifecycle.instanceReadyTimeout`. OME tries the revision again after a backoff. | Fix the cause. |
| Gate `Held` | The revision itself kept failing, for example on an image that can't be pulled, and used up its attempts, three with the chart. | Change the pod template, or [release the revision](../../guides/roll-out-changes/release-a-held-revision.md). |

[RolloutHold](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-RolloutHold) lists the gates that rollout groups add.

### Extra pods hold surge slots

Under `SurgeThenDrain` with a capped `maxSurge`, every pod that the API still lists for an Instance beyond the Instance's own pod count holds a surge slot. That keeps the ceiling that `maxSurge` sets: the component never carries more pods than its Instances plus the budget allow, so a slot an old pod still holds is not a slot the next update can take. When those slots deny an update, the `Budget` hold names the pods:

```bash
kubectl get inferenceservice llama-3-2-3b-instruct -n llama-demo \
  -o jsonpath='{.status.components.engine.lifecycle.rolloutHold}'
```

```output
{"gate":"Budget","reason":"per-Component surge budget 1 exhausted (would become 2); Terminating pod llama-3-2-3b-instruct-engine-0-default-1 still counts against the surge budget until its deletion grace elapses","since":"2026-09-27T08:14:02Z","target":"llama-3-2-3b-instruct-engine-7b4c2e19"}
```

- A Terminating pod is one OME already deleted but the API still lists, such as the replacement of a [failed attempt](#surgethendrain) or a pod of an Instance the component scaled away. It counts until it exits or its deletion grace elapses, at the pod's `metadata.deletionTimestamp`. The pod stops counting then even if it lingers, for example on a stuck finalizer, and OME wakes at that moment to retry the waiting update. Don't raise `maxSurge` for this hold: it clears by itself.
- A live extra pod, which the reason reports as `extra pod llama-3-2-3b-instruct-engine-1-default-1 holds a surge slot until a start on its Instance replaces it`, is a replacement that a failed update attempt left running. Its slot frees when OME next starts an update on its Instance: that start evicts the pod before it creates anything, so it takes the slot the pod held and isn't charged twice. An [in-place update](#the-extra-pod-from-a-failed-surge) on its Instance creates nothing, so it deletes the pod itself and waits out its termination before it patches the serving pod. Until then, updates on the component's other Instances can't use the slot.

A pod that an in-flight update still owns isn't named: a drained old pod holds its Instance's surge slot through the update itself, which doesn't finish until the pod is gone. For a leader and its workers, extra pods count in whole Instances: their number is divided by the Instance's pod count and rounded up, so the eight draining pods of a scaled-away eight-pod Instance hold one slot.

## Changing the worker count

For a component with a `leader` and a `worker`, the revision records `worker.size` beside the pod template. Changing `worker.size` alone records a new revision, and OME moves each Instance onto it as it does for a new pod template: whole Instances at a time, under the component's strategy and within its budgets and gates. OME never resizes a running Instance's pods.

Each Instance runs the worker count that its own revision records, not the count in the spec:

- An Instance still on the old revision keeps its old workers until its own update, so Instances of both counts serve side by side during the rollout.
- Under [SurgeThenDrain](#surgethendrain), the replacement Instance comes up at the new count while the old Instance keeps serving at its old one, so the cluster needs room for both.
- A repair doesn't change the count. OME refills a missing worker pod at the count the Instance runs, and an Instance it rebuilds on its own revision comes back at that revision's count.
- A rollback to a stored revision, such as a [canary rollback](../../guides/roll-out-changes/promote-or-roll-back-a-canary.md), returns each Instance to the worker count that revision recorded, along with its pod template.

[Serve a multi-node model](../../guides/omenative/serve-a-multi-node-model.md) shows where `worker.size` is set, in the InferenceService or its runtime.

## Changing the pod template mid-surge

Changing the pod template again while a [SurgeThenDrain](#surgethendrain) update is in flight records a newer revision and withdraws the one the update is moving to. OME doesn't keep driving a surge toward a withdrawn revision: a new pod built for it has nothing to promote to. Each single-pod surge OME ends this way records a Normal `SurgeAbandoned` event on the InferenceService, not a warning: the withdrawn revision never got the chance to fail.

While a single-pod Instance's old pod still serves, OME abandons the surge at once, whether or not the new pod is ready, unless [the pairing drain gate keeps the new pod in rotation](#a-surge-kept-for-pairing):

1. OME takes the new pod out of rotation if it's serving, then deletes it. A pod that never served is deleted with the chart's `ome.controller.lifecycle.abandonedReplacementGracePeriod`, 30 seconds, instead of its own `terminationGracePeriodSeconds`.
2. Once the pod is gone, the Instance returns to `Ready` on the revision it runs. The old pod has kept serving throughout, so capacity never drops.
3. The Instance then moves toward the newest revision as a new update, through the same budgets and gates as any other, under the strategy the component has now.

```bash
kubectl get events -n llama-demo --field-selector reason=SurgeAbandoned \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE     MESSAGE
Normal   OMENative component=engine instance=0 abandoned superseded surge to llama-3-2-3b-instruct-engine-7b4c2e19; re-surging toward llama-3-2-3b-instruct-engine-9d1f4a02
```

When your change takes the Instance back to the revision it already runs, there's nothing left to move to: the message reads `abandoned surge to withdrawn revision …; the Instance stays on revision …` instead, and no new update starts. And when the new pod is ready but the old pod is already gone, OME finishes the surge instead: deleting the only pod the Instance has left would leave it nothing to serve with, so that pod promotes on the revision it was built for, and the newest revision rolls from there.

Once the Instance hands over — the new pod has taken over serving, and OME has taken the old pod out of rotation to drain it — the surge is past the point of no return. It finishes on the revision it started toward, and the Instance then starts a second update toward the newest one.

If the new pod is lost after that hand-over, OME doesn't rebuild it for the withdrawn revision. The update ends where the Instance stands, with a `SurgeAbandoned` event:

- An old pod that isn't already terminating returns to rotation: OME lifts the hold that was draining it, and the Instance is `Ready` on the revision that pod runs. The message ends with `the replacement was lost after it took over serving and nothing is rebuilt at it; the source returns to rotation on revision …`.
- With the old pod gone too, nothing is left to serve. The Instance re-enters `Failed` with no operation, and OME rebuilds it at the newest revision from scratch — a fresh start, not a repair. The message ends with `no source pod stands, so the Instance re-enters as a fresh start at revision …`.

An update that already [failed](../omenative/instances.md#when-an-instance-fails) needs no abandoning: its next attempt commits to the newest revision. A multi-pod Instance follows the same rules with its whole replacement Instance, and its abandonment events use the reason `GangSurgeAbandoned` — a Normal event here, unlike the warning after a failed update. Only a withdrawn revision ends this way: a replacement gang that loses a member while its revision is still the roll's target is [rebuilt at once](#a-replacement-gang-lost-after-the-hand-over). A strategy change withdraws nothing: see [Changing the strategy mid-rollout](#changing-the-strategy-mid-rollout).

### A surge kept for pairing

While a [wire protocol change](../rollouts-and-traffic/rollout-groups.md#change-the-engine-decoder-wire-protocol) rolls out, a serving new pod can be the only partner that the other component's serving pods have. The pairing drain gate then keeps the new pod in rotation, and OME finishes the surge instead of abandoning it: deleting the new pod would strand the pods that pair with it. The old pod drains, the Instance promotes on the withdrawn revision, and the Instance then starts a second update toward the newest one, as after any hand-over.

As the old pod leaves rotation, OME records one Normal `SurgeKeptForPairing` event on the InferenceService, which names the withdrawn revision, the newest one and the gate's reason. For the engine of `mistral-pd` from that section — one engine, one decoder, moving to the token `kv-v2` — whose pod template changed again while the decoder already served on `kv-v2` and the engine's new pod served beside its old one:

```bash
kubectl get events -n mistral-demo --field-selector reason=SurgeKeptForPairing \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE     MESSAGE
Normal   OMENative component=engine instance=0 keeps its serving replacement on withdrawn revision mistral-pd-engine-5c21f3aa in rotation, promotes to that revision, and only then rolls toward mistral-pd-engine-8d47e2b1: pairing protocol transition to "kv-v2": draining the serving engine pods of cohort "kv-v2" would leave no pairable serving engine+decoder pair; holding the drain until cohort "kv-v2" serves on both Components
```

Only the `Pairing` gate keeps a surge this way, and only a new pod that's already serving: one that never entered rotation is nothing's partner, and OME abandons it as usual. The old pod's drain waits for its own gates as ever — under a pause, or while a gate holds that drain, both pods keep serving and the surge stays pinned. A multi-pod Instance's kept surge works the same with its whole replacement Instance, and uses the same `SurgeKeptForPairing` reason.

## An in-place update kept for pairing

Changing the pod template again while an [in-place update](#in-place-updates) runs abandons nothing: there's no replacement pod to withdraw. The open attempt follows the newest revision — the next pass patches the pod onto it instead, and the Instance promotes there. A change beyond the images falls back or is refused, as for any in-place update.

One retarget waits: a further [wire protocol change](../rollouts-and-traffic/rollout-groups.md#change-the-engine-decoder-wire-protocol) while a pod of the Instance serves, the in-place analogue of [a surge kept for pairing](#a-surge-kept-for-pairing). The coordination gate admitted the patch onto the token of the revision the attempt opened with, and a pod patched straight onto the newer token could serve beside no partner of it. So the attempt finishes on the admitted revision: the pod keeps that token, under its `ome.io/pairing-protocol` label, and the Instance promotes to `Ready` on it. Only then does the Instance roll toward the newest revision, as a new update through the gate, which admits the next token once a partner serves it. Even a change taken back to the token the pod ran before waits the same way, promoting on the admitted revision first.

As the Instance promotes, OME records one Normal `InPlaceKeptForPairing` event on the InferenceService, which names both revisions and their tokens. For the engine of `mistral-pd` from that section — one engine, one decoder, the engine updating in place — whose token moved again to `kv-v3` while the patch the gate admitted onto `kv-v2` was finishing:

```bash
kubectl get events -n mistral-demo --field-selector reason=InPlaceKeptForPairing \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE     MESSAGE
Normal   OMENative component=engine instance=0 keeps its pod on revision mistral-pd-engine-3f82c6d1, whose pairing protocol "kv-v2" the coordination gate admitted the patch onto, promotes to that revision, and only then rolls toward mistral-pd-engine-a94d7e20 on pairing protocol "kv-v3"
```

Only a move between two tokens is kept. A retarget that keeps the attempt's token, or where either revision names none, follows the target as usual; so does one that finds the pod out of rotation, restarting under the patch — a pod that isn't serving is nothing's partner. And when the ControllerRevision the attempt opened with is gone, there's nothing left to finish on: the attempt follows the target.

## Changing the strategy mid-rollout

An Instance that's already moving finishes with the strategy it started with, which its [`operation.strategy`](../omenative/instances.md#operations) records. Every other Instance uses the new strategy when it next moves, including one that `InPlaceOnly` refused or whose update failed. Changing the strategy doesn't reset the revision's retries.

## Observe an update

Every update announces when it reaches an Instance and when it finishes, with a pair of Normal events on the InferenceService — the grep handles for a rollout's per-Instance progress. An [in-place update](#in-place-updates) records `InPlaceUpdateStarted` and `InPlaceUpdateCompleted`. Every update that replaces pods records `RecreateUpdateStarted` and `RecreateUpdateCompleted`, under `SurgeThenDrain` and `RecreatePod` alike, and the message names the path the update takes:

- A [SurgeThenDrain](#surgethendrain) update of a single-pod Instance starts with `surge to revision … (newOrdinal=1)` when the Instance enters the surge — `newOrdinal` is the ordinal the new pod takes, the Instance's other one — and completes with `surge to revision … complete (activeOrdinal=1)` when the new pod promotes, once the old pod is gone.
- For a leader and its workers, the update starts with `gang surge to revision … (surge-index=2)` when OME claims the replacement Instance's [index](../omenative/instances.md#index), before its pods exist, and completes with `gang surge complete: instance 2 promoted to revision …` once the replacement serves alone and the old Instance's record is removed. Both messages key on the old index, and the completion names the index the Instance serves under from now on.
- A recreate — `RecreatePod`, or an in-place strategy [recreating the pods](#in-place-updates) — starts with `recreate (revision … -> …, incarnation=2)` when the attempt opens, before the old pods drain: the parenthesis names the old and new revisions and the new [incarnation](../omenative/instances.md#incarnation). For an Instance with no running revision on record, it reads `rebuild of a set that never served -> …` instead, or `rebuild after a failed create -> …` for an Instance that was never `Ready`. The update completes with `recreate to revision … complete` when the rebuilt set promotes.
- An in-place update starts with `in-place update to revision …` when the patch attempt opens, and completes with `in-place update to revision … complete` when the Instance promotes to `Ready`, every pod back in rotation with its new images confirmed running.

Each message starts with the Instance's key, such as `OMENative component=engine instance=0`. OME records the started event once, on the pass that opens the update, before it touches a pod; a pass that resumes the open update repeats nothing.

After an image change to [the example's engine](#the-four-strategies), whose two Instances update in place, list the Instances the update has finished:

```bash
kubectl get events -n llama-demo --field-selector reason=InPlaceUpdateCompleted \
  -o custom-columns=TYPE:.type,MESSAGE:.message
```

```output
TYPE     MESSAGE
Normal   OMENative component=engine instance=0 in-place update to revision llama-3-2-3b-instruct-engine-7b4c2e19 complete
Normal   OMENative component=engine instance=1 in-place update to revision llama-3-2-3b-instruct-engine-7b4c2e19 complete
```

A started event with no completed one is an update still in flight, or one that never finished: a failed attempt reports through `InstanceFailed` and [the holds](#when-a-rollout-doesnt-move), and a surge that a further change ended records [`SurgeAbandoned` or `GangSurgeAbandoned`](#changing-the-pod-template-mid-surge) instead. An in-place update that stands still right after its started event can be waiting out the termination of [a failed surge's extra pod](#the-extra-pod-from-a-failed-surge), which a Normal `ExtraPodRemovalRequested` event announces. A [restart or repair](../omenative/instance-restart-policy.md#observe-a-restart) isn't an update: it announces itself with `RestartTriggered` and `RestartCompleted`.

## Next steps

- [Instances](../omenative/instances.md): pod names, indices, and the phases an update moves an Instance through.
- [Rollout groups](../rollouts-and-traffic/rollout-groups.md): roll several components out together.
- [Pause and resume a rollout](../../guides/roll-out-changes/pause-and-resume-a-rollout.md): stop rollout work and continue it later.
- [Release a held revision](../../guides/roll-out-changes/release-a-held-revision.md): retry a revision that OME stopped retrying.
