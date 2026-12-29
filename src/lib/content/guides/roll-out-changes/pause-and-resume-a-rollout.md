---
title: Pause and resume a rollout
description: Pause in-flight rollout work on an OMENative InferenceService with the alpha kubectl ome rollout pause action, and continue it with resume.
since: v1.3
---

A pause holds the rollout of an [InferenceService](../../concepts/serving/inference-services.md) while you look into a problem: no update, migration or new [Instance](../../concepts/omenative/instances.md) starts, and a canary stays on its step. A pause lasts until you resume it, and then OME carries on where it stopped. You pause with `kubectl ome rollout pause` and resume with `kubectl ome rollout resume`. Both act on the components that use the OMENative [deployment mode](../../concepts/architecture/deployment-modes.md).

!!! note "Alpha"
    `kubectl ome rollout pause` and `resume` are alpha. Their flags and behavior can change between releases.

<div class="prerequisites" markdown>

- OME v1.3 or later, and an InferenceService `chat` in the namespace `prod` with at least one OMENative component. Multi-node engines and decoders use OMENative by default, and any component can [opt in](../../concepts/architecture/deployment-modes.md#opt-in-to-omenative).
- Rollout or lifecycle work in progress on `chat`, such as the update that a change to `spec.engine` starts. To pause before you change anything, see [Pause with kubectl annotate](#pause-with-kubectl-annotate).
- The kubectl-ome plugin, and the permissions in [Required RBAC](../../reference/kubectl-ome/guarded-actions.md#required-rbac). See [kubectl-ome overview and install](../../reference/kubectl-ome/overview.md).
- If OME isn't installed in the namespace `ome`, add `--ome-namespace <namespace>` to each command.

</div>

## What a pause holds

`pause` sets the `ome.io/rollout-paused` annotation on the InferenceService to `true`. The deeper value, `freeze`, holds repairs too. Only the exact values `true` and `freeze` count, so `True` isn't a pause. A pause holds only the components that use OMENative:

| Work | While paused |
| --- | --- |
| Updates | No Instance starts an update. A [`SurgeThenDrain`](../../concepts/architecture/omenative-update-strategies.md#surgethendrain) update under way stops before its old pods start draining, so old and new pods run side by side until you resume. On a multi-pod Instance it stops on its current step, even mid-drain with old pods out of service. Other updates under way finish. |
| New Instances | None start, whether you raise the replicas or an autoscaler does. One already being created can finish. |
| Migrations | None start or advance. |
| Canaries | Stay on their step, and a revision that appears during the pause starts no canary. A promote or rollback request waits until the pause ends, and so does an [`ome.io/rollout-resume` request](#the-resume-annotation-disappears-and-nothing-resumes). |
| [Rollout groups](../../concepts/rollouts-and-traffic/rollout-groups.md) | Blue-green, rolling-update and sequential groups stop in the phase `Paused`. |
| Spec changes | Roll out when you resume. Setting or removing the annotation starts no rollout of its own. |
| Repairs | At `true`, repairs go on as the [restart policy](../../concepts/omenative/instance-restart-policy.md) sets them. At `freeze`, no repair starts, and one under way finishes. The kubelet still restarts containers at either depth. |
| Scale-down and deletion | Go ahead. |

An Instance's [readiness deadline](../omenative/set-instance-readiness-deadlines.md) stops during the pause, and restarts in full when you resume, and a migration request's [deadline](../../concepts/omenative/migration-and-transient-scale.md#deadline) stops and restarts the same way. Other clocks keep running and act as soon as you resume. A canary whose timed gate ran out advances, and a canary step still waiting for its new Instances fails if its ready timeout passed. An attempt whose pod stayed unschedulable or stuck past its grace period fails too.

!!! warning "Deleted pods wait for the resume"
    Under the restart policy `None`, the default for single-pod Instances, a pod that's deleted during a pause, for example by a node drain, isn't replaced until you resume. Until then, a single-pod Instance that lost its pod shows `Pending`.

While the service is paused, `kubectl ome rollout promote` and `rollback` refuse, and `kubectl ome migration start` refuses a new migration.

## Step 1: Pause the rollout

```bash
kubectl ome rollout pause chat -n prod
```

The command checks that `chat` has work to hold, prints a preview of the change to stderr, and asks `Confirm this exact action? [y/N]`. The preview's `Affected` row lists the components that the pause holds. After you answer `y`, it prints the result:

```output
FIELD           VALUE
action          rollout pause
target          InferenceService/prod/chat
dry-run         none
accepted        Yes
applied         Yes
request-id      -
revision-hash   -
message         API accepted annotation request; convergence not obse...
follow-up       kubectl ome rollout status chat -n prod --context=pro...
hint            Use -o json or -o yaml for full values.
```

`applied` means that the API server stored the annotation, not that OME has acted on it yet. In a script, pass `--yes` instead of answering the prompt. To check the change without storing it, add `--dry-run server`. [Guarded actions](../../reference/kubectl-ome/guarded-actions.md) explains the preview and the result.

Check the annotation:

```bash
kubectl get inferenceservice chat -n prod \
  -o custom-columns='NAME:.metadata.name,PAUSED:.metadata.annotations.ome\.io/rollout-paused'
```

```output
NAME   PAUSED
chat   true
```

## Step 2: Check the hold

OME writes an InferenceReplica named `<InferenceService>-<component>` for each OMENative component, and passes the pause on to it. Check that each one is paused:

```bash
kubectl get inferencereplica -n prod -l ome.io/inferenceservice=chat \
  -o custom-columns='NAME:.metadata.name,PAUSED:.spec.paused,MODE:.spec.pauseMode'
```

```output
NAME          PAUSED   MODE
chat-engine   true     <none>
```

An OMENative decoder or router adds a row of its own. At the `freeze` depth, MODE shows `Freeze`. `kubectl ome rollout explain chat -n prod` also shows the pause, as the hold `GlobalPause` in its `Effective` view.

## Step 3: Resume the rollout

When you're ready, resume the rollout:

```bash
kubectl ome rollout resume chat -n prod
```

The preview shows the annotation that `resume` removes, `ome.io/rollout-paused`, and its value. `resume` ends either depth, `true` or `freeze`. After you answer `y`, it prints the result:

```output
FIELD           VALUE
action          rollout resume
target          InferenceService/prod/chat
dry-run         none
accepted        Yes
applied         Yes
request-id      -
revision-hash   -
message         API accepted annotation request; convergence not obse...
follow-up       kubectl ome rollout status chat -n prod --context=pro...
hint            Use -o json or -o yaml for full values.
```

OME then carries on with the work it held, including any change you made to the spec during the pause. Check that the annotation is gone:

```bash
kubectl get inferenceservice chat -n prod \
  -o custom-columns='NAME:.metadata.name,PAUSED:.metadata.annotations.ome\.io/rollout-paused'
```

```output
NAME   PAUSED
chat   <none>
```

## Pause with kubectl annotate

`pause` needs work in progress, and always sets `true`. Set the annotation yourself to hold a change before you make it, to hold repairs too, or to pause a service that declares an encoder, [which `pause` refuses](#omes-status-is-stale). To hold the next change, pause first, then change the spec:

```bash
kubectl annotate inferenceservice chat -n prod ome.io/rollout-paused=true
```

```output
inferenceservice.ome.io/chat annotated
```

The change waits until you resume. To hold repairs as well, set `freeze`:

```bash
kubectl annotate inferenceservice chat -n prod ome.io/rollout-paused=freeze --overwrite
```

```output
inferenceservice.ome.io/chat annotated
```

To go back, set `true` with `--overwrite`. However you set the pause, `kubectl ome rollout resume` ends it — unless the service declares all four roles, where [`resume` refuses too](#omes-status-is-stale): then remove the annotation yourself with `kubectl annotate inferenceservice chat -n prod ome.io/rollout-paused-`.

## Troubleshooting

A refusal changes nothing. These errors exit `1`, except a patch conflict, which exits `3`. They're the ones you're most likely to see. [Refusals](../../reference/kubectl-ome/rollout.md#pause-and-resume-refusals) and [Target checks](../../reference/kubectl-ome/guarded-actions.md#target-checks) list the rest.

### No active work was observed

```text
error: action refused: no applicable active rollout or lifecycle work was observed
```

`pause` holds only work in progress, and found none. [`kubectl ome rollout status`](../../reference/kubectl-ome/rollout.md#status) shows where the rollout is. To hold a change before you make it, [set the annotation yourself](#pause-with-kubectl-annotate).

### OME's status is stale

```text
error: action refused: controller safety evidence is stale or inconsistent
```

OME's status doesn't match the InferenceService yet, or contradicts itself. This happens most often right after a change. Wait a moment and run the command again. If it keeps failing, check the ISSUES row of `kubectl ome rollout status chat -n prod`, which the `status` [output fields](../../reference/kubectl-ome/rollout.md#status-output-fields) explain.

On a service that declares [`spec.encoder`](../../concepts/serving/inference-services.md#the-encoder) beside at most two other roles, though, `pause` always refuses this way, and waiting changes nothing: the replica evidence it reads knows the engine, the decoder and the router, and the encoder's replica fails the check, as [How the actions run](../../reference/kubectl-ome/rollout.md#how-the-actions-run) explains. [Set the annotation yourself](#pause-with-kubectl-annotate) to pause such a service; it holds the encoder's work like the rest. `resume` reads no replica evidence, so it ends the pause as usual.

When the service declares all four roles — the engine, the decoder, the router and the encoder — `pause` and `resume` both refuse earlier, with `error: action refused: safety inputs exceed inspection bounds`: the four entries OME records in the service's `status.components` exceed the [target checks'](../../reference/kubectl-ome/guarded-actions.md#target-checks) cap of three. This refusal never clears either. The annotation still pauses such a service, and removing it resumes: OME reads the annotation, not the CLI's caps.

### The patch conflicts with a newer change

```text
error: guarded annotation patch rejected; refresh rollout status and retry explicitly
```

The InferenceService changed between the preview and the patch, so nothing was applied. Any write changes it, OME's own status updates included, so a long wait at the prompt makes this more likely. Run `kubectl ome rollout status chat -n prod`, then run the command again.

### The service is already paused

```text
error: action refused: service is already paused; freeze is preserved
```

`pause` found the annotation already set to `true` or `freeze`, so there's nothing to do. To change the depth, see [Pause with kubectl annotate](#pause-with-kubectl-annotate).

### The service has no recognized pause

```text
error: action refused: service has no recognized pause
```

`resume` found no pause to end: the annotation is missing, or holds a value other than exactly `true` or `freeze`, such as `True`. No pause holds the service. To clear such a value, remove the annotation:

```bash
kubectl annotate inferenceservice chat -n prod ome.io/rollout-paused-
```

```output
inferenceservice.ome.io/chat annotated
```

You also see this refusal when you run `resume` while a canary sits at `Failed` or `RolledBack` on a service that isn't paused. `resume` ends only a pause, and those phases aren't one: they hold until you act, even through a pause and resume. What re-enters a parked canary, on the revision it parked with, is the `ome.io/rollout-resume` annotation, a separate controller verb that no `kubectl ome` command sets. Set it to the parked canary revision hash, from the component's canary status:

```bash
kubectl get inferenceservice chat -n prod \
  -o jsonpath='{.status.components.engine.canary.canaryRevisionHash}'
```

```output
bbbbbbbb
```

```bash
kubectl annotate inferenceservice chat -n prod ome.io/rollout-resume=bbbbbbbb
```

```output
inferenceservice.ome.io/chat annotated
```

A bare hash re-enters whichever canary carries it. When more than one canary is parked, scope the value to one [canary unit](../../concepts/rollouts-and-traffic/rollout-groups.md#canary) as `<component>=<hash>`, with `engine`, `decoder` or `router`. An engine and a decoder roll as one unit, so `decoder=<hash>` and `engine=<hash>` name the same canary. kubectl reads the key up to the first `=`, so the value's own `=` needs no escaping:

```bash
kubectl annotate inferenceservice chat -n prod ome.io/rollout-resume=engine=bbbbbbbb
```

```output
inferenceservice.ome.io/chat annotated
```

OME clears the phase, re-enters the canary toward that revision, and removes the annotation once it acts. Where it re-enters depends on how the canary parked. A canary that stopped without a rollback, as after a ready timeout, continues at the step the stop interrupted, and the traffic split stays where the park left it; when the fleet already runs more of the canary revision than that step stages, OME skips to the first later step that covers it. A rolled-back canary — parked `RolledBack`, or parked `Failed` by a rollback that found no retained stable revision to return to — starts its steps over from the first step with no traffic, with the same skip past steps that Instances still on the rejected revision already cover. Either way the resume waives nothing: the resumed step's capacity wait, gate and ready timeout run again from now, so a revision that failed there fails again unless you fixed the cause. An approval doesn't carry over either: [the resume consumes a promote or promote-force that names the resumed revision](#the-resume-annotation-disappears-and-nothing-resumes), so a manual gate on the resumed step waits for a fresh one. A `Failed` canary can be [rolled back](promote-or-roll-back-a-canary.md#roll-back-the-canary) instead, and a fix that produces a new revision starts a fresh canary either way.

The admission webhook checks the value when you set it: the hash, bare or scoped, is lowercase letters and digits, at least 6 of them, and the scope is one of the three components above. It rejects anything else, such as `true` or `engine=`, with a message that ends in `(InvalidRolloutResumeTarget)`.

### The resume annotation disappears and nothing resumes

OME acts on an `ome.io/rollout-resume` request once and removes the annotation, whether or not it resumed anything, so the annotation vanishing on its own tells you nothing. The events on the InferenceService do: a resume that applied records the Normal event `RolloutResumed`, such as `resumed engine from Failed: the canary continues at step 1 of 2 (engine 1 of 4 Instances on revision bbbbbbbb); the step's capacity wait, gate and ready timeout run again from now`. The message counts steps from 0, reads `starts its steps again at` in place of `continues at` after a rollback, and lists in parentheses each member's ready Instances on its canary revision, the primary first. A resume that couldn't apply records the Warning event `RolloutResumeRejected` with the reason:

```bash
kubectl get events -n prod --field-selector reason=RolloutResumeRejected \
  -o custom-columns=TYPE:.type,OBJECT:.involvedObject.name,MESSAGE:.message
```

```output
TYPE      OBJECT   MESSAGE
Warning   chat     resume rejected for engine: no member of the unit targets revision "bbbbbbbb" any more (engine targets aaaaaaaa); the request is removed
```

The rejection is one of four:

- **The value addresses no canary, parked or in flight**: no canary carries the bare hash, or no canary group covers the scope's unit. OME removes the request at once, so it can't fire later on a canary that happens to get the same hash.
- **The hash isn't the parked canary revision**: the value is stale, such as a hash kept from an earlier canary. The message names the parked revision; set the annotation again with it.
- **No member of the unit targets the revision any more**, as in the output above: the spec went back to the stable revision after the park, so nothing is left to roll, and a re-entry would have nothing to move. The message lists what each member targets.
- **No rollout run is pinned, so there is no plan to re-enter**: a `Failed` hold normally keeps its rollout run open, and this one has none, so there are no steps to re-enter.

Two more cases leave no event. A value that addresses a canary that isn't parked is removed with no effect: the canary is still in flight, the scoped unit has none, or an earlier pass already applied the resume. And while the service is [paused](#what-a-pause-holds), OME doesn't act on the request at all: the annotation stays until the pause ends.

A resume that applies also consumes the standing requests that would act on the resumed canary, in one write before the step re-arms: a live `ome.io/rollout-rollback`, which left in place would roll the resumed canary straight back, and an `ome.io/rollout-promote` or `ome.io/rollout-promote-force` whose value is the resumed canary revision hash. An approval that names the resumed revision is spent by the resume itself, not carried into the resumed step, so a manual gate there waits for a fresh promote; an approval naming a different revision stays. When that write fails because the service changed between the read and the write, or when an approval landed that the controller's copy hadn't seen, nothing resumes: the canary stays parked, every request stays in place, and the controller retries.

### A promote or rollback request is present {#discard-pending-actions-on-resume}

```text
error: action refused: a rollout promote or rollback mailbox is present
```

The InferenceService has an `ome.io/rollout-promote` or `ome.io/rollout-rollback` annotation. After a canary rollback, the rollback annotation stays until a different target revision appears, as [Roll back the canary](promote-or-roll-back-a-canary.md#roll-back-the-canary) explains.

For `pause`, wait until OME acts on a promote request, or cancel it with `kubectl annotate inferenceservice chat -n prod ome.io/rollout-promote-`. Remove a rollback annotation the same way, with `ome.io/rollout-rollback-`. That doesn't retry the rejected revision.

For `resume`, remove the request in the same patch that ends the pause. `--discard-pending-actions` needs `--yes`:

```bash
kubectl ome rollout resume chat -n prod --discard-pending-actions --yes
```

The result shows `applied` `Yes`. Discarding a request that OME hadn't acted on cancels it, so send it again after the resume if you still want it. To keep the request instead, remove only the pause annotation, and OME acts on it once the pause is gone:

```bash
kubectl annotate inferenceservice chat -n prod ome.io/rollout-paused-
```

```output
inferenceservice.ome.io/chat annotated
```

### The runtime is unavailable or inconsistent

```text
error: action refused: active runtime is unavailable, inconsistent or unbound
```

Either no component of `chat` uses OMENative, or the runtime that OME reports differs from the spec, as right after a runtime change. A single-node component uses RawDeployment unless it [opts in](../../concepts/architecture/deployment-modes.md#opt-in-to-omenative), and [`kubectl ome runtime effective`](../../reference/kubectl-ome/runtime.md#effective) shows each component's mode. After a runtime change, wait a moment and run the command again.

### The API request fails

```text
error: required Kubernetes API request failed; check access and connectivity
```

The InferenceService doesn't exist, RBAC denied a request, the admission webhook rejected the patch, the server or the network failed, or a runtime revision that `chat` names is missing or unreadable. The command doesn't show the API server's message.

When the error comes after the preview and your confirmation, the patch may have been stored anyway, so check the annotation, as at the end of [Step 1](#step-1-pause-the-rollout), before you run the command again. Do the same after `context deadline exceeded` or `API response is not bound to the request; outcome unknown, check rollout status`. An error before the preview means the command refused during its reads and sent nothing.

The error doesn't always mean the API server is unreachable. When `chat` sets `spec.runtime.name`, `pause` and `resume` read the [runtime revisions](../../concepts/runtimes/runtime-revisions.md) named by `spec.runtime.revision` and `status.pinnedRevisionName` from the OME namespace, and refuse before the preview unless every read succeeds, even with `--yes`. A pinned revision that was deleted, a missing `get` permission on ControllerRevisions in the OME namespace, or a wrong `--ome-namespace` all end this way, even when `chat` follows the live runtime with `autoSync`. To tell them apart, run `kubectl ome runtime effective chat -n prod`: it reports the same failed read as a `RevisionNotFound` or `RevisionUnavailable` issue instead of failing, and its [output fields](../../reference/kubectl-ome/runtime.md#effective-output-fields) explain the codes.

To see a webhook's message, make the same change with `kubectl annotate` and `--dry-run=server`, which stores nothing:

```bash
kubectl annotate inferenceservice chat -n prod ome.io/rollout-paused=true --dry-run=server
```

If the webhook admits the change, kubectl prints:

```output
inferenceservice.ome.io/chat annotated (server dry run)
```

## Next steps

- [Promote or roll back a canary](promote-or-roll-back-a-canary.md): advance a gated canary step, or abort the canary.
- [kubectl ome rollout](../../reference/kubectl-ome/rollout.md#pause-and-resume): every flag and refusal of `pause` and `resume`.
- [OMENative update strategies](../../concepts/architecture/omenative-update-strategies.md): how OMENative replaces an Instance's pods.
