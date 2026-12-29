---
title: kubectl ome instance
description: List the Instances of an InferenceService's OMENative components, inspect one Instance, show a component's retry blocks, and release a held revision (alpha).
since: v1.3
---

`kubectl ome instance` shows the [Instances](../../concepts/omenative/instances.md) of an [InferenceService](../../concepts/serving/inference-services.md)'s [OMENative](../../concepts/architecture/deployment-modes.md#omenative) components. An Instance is one replica of a component: one pod, or a leader pod and its workers, which OME updates, repairs and reports as one unit. Use `list` to find an Instance that isn't `Ready`, `status` to see its pods and their warnings, and `retry-blocks` to see which revisions OME is retrying or holding, and why. Once you've fixed the cause, the alpha `release-held` lets OME try a held revision again.

OME reports the Instances in the status of the InferenceReplica it creates for each component, named `<InferenceService>-<component>`, such as `chat-engine`. Only components with such an InferenceReplica appear, and of those only the engine, the decoder and the router: [Opt in to OMENative](../../concepts/architecture/deployment-modes.md#opt-in-to-omenative) shows how a component gets the mode, and [The encoder never appears](#the-encoder-never-appears) covers the one OMENative component whose InferenceReplica the subcommands leave out. A standalone InferenceReplica — one you create directly — appears in no report, even when an InferenceService [fronts it](../../concepts/serving/inference-services.md#referenced-replicas): see [Which replicas the command reads](#which-replicas-the-command-reads).

```text
kubectl ome instance SUBCOMMAND INFERENCESERVICE [flags]
```

| Subcommand | What it does |
| --- | --- |
| [`list`](#list) | Lists the Instances of the OMENative engine, decoder and router. |
| [`status`](#status) | Shows one Instance, with its pods and their Warning events. |
| [`retry-blocks`](#retry-blocks) | Shows the retry blocks of one component. |
| [`release-held`](#release-held) | Alpha. Asks OME to release one held revision. |

`status`, `retry-blocks` and `release-held` act on one component, which `--component` names: `engine`, `decoder` or `router`. An InferenceService's [encoder](#the-encoder-never-appears) isn't one of them: `--component encoder` is refused. `-o json` and `-o yaml` print the whole report, as an `InstanceListReport`, `InstanceStatusReport`, `InstanceRetryBlocksReport` or `ActionResult`. Only `status` has a wide view: `release-held` treats `-o wide` as `table`. The overview covers the other [output formats](overview.md#output-formats) and the [permissions](overview.md#required-rbac) each command needs.

`list` and `status` say how current the status they show is, with an evidence level:

| Evidence | Meaning |
| --- | --- |
| `Reported` | The status is current. |
| `Stale` | OME hasn't caught up with the latest change, so the rows can be out of date. |
| `Malformed` | The status contradicts itself or holds invalid values. |
| `Unavailable` | The CLI has no status it can use, as when OME hasn't written it yet. |

## Which replicas the command reads

Every subcommand takes an InferenceService, never an InferenceReplica. It reads the InferenceService first, so naming a standalone replica — an [InferenceReplica](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-InferenceReplica) you create directly, with no parent InferenceService — fails:

```bash
kubectl ome instance list pool-a -n prod
```

```output
error: get InferenceService "prod/pool-a": inferenceservices.ome.io "pool-a" not found
```

The subcommands then keep only the InferenceReplicas that record the InferenceService as their parent — `spec.parentRef` names it, the `ome.io/inferenceservice` label carries its name, and their controller owner reference points at it — and whose `spec.component` is `engine`, `decoder` or `router`, with the `component` label matching it. OME writes all of these on every InferenceReplica it creates, so the engine's, the decoder's and the router's appear. A replica that doesn't claim the InferenceService isn't shown and raises no issue, whatever its name. A replica that claims it but fails any other check is reported as left out: as the `summary` value `REJECTED` in `list`, an `ID_REJECT` issue row in `retry-blocks`, or an `issue` row `IdentityRejected` in `status`. An [encoder's replica](#the-encoder-never-appears) is always reported that way.

A standalone replica claims no InferenceService, so no subcommand shows its Instances. Read them from the replica itself: in `kubectl get inferencereplica pool-a -n prod -o yaml`, they're the rows of `status.instanceStatuses`, or of `status.instanceStatusColumns` when `status.instanceStatusEncoding` is `ColumnarV2`. [`kubectl ome get ir`](get.md#inferencereplicas-columns) finds standalone replicas: their PARENT column shows `-`.

An InferenceService whose [`spec.replicaRefs`](../../concepts/serving/inference-services.md#referenced-replicas) fronts standalone replicas has no InferenceReplicas of its own, and the fronted replicas never claim it. The service does write on them: while it declares a `spec.rollout`, it holds their rollout-control fields — the pause in `spec.paused`, the canary partition in `spec.pacing.partition` — and stamps the `ome.io/composed-fields` annotation, whose value names the service and the fields it holds; it releases them all once it no longer declares the rollout. But a write isn't a claim: the hold sets none of the markers above — no `spec.parentRef`, no label, no owner reference. So the report is empty while the fronted pools serve, even mid-rollout:

```bash
kubectl ome instance list front -n prod
```

```output
COMP   IDX/INC   PHASE   PODS   REVS   AOF   EVIDENCE
-      -         -       -      -      ---   OK
```

The empty table isn't an error: the command read everything, found no InferenceReplica that claims `front`, and exits `0`. `status` and `retry-blocks` read the same collection, so they can't see the fronted replicas either. To inspect a fronted pool's Instances, read the replica itself, as above.

### The encoder never appears

An InferenceService that declares [`spec.encoder`](../../concepts/serving/inference-services.md#the-encoder) runs every component in OMENative — the webhook requires that, with reason `EncoderRequiresOMENative` — so OME creates an InferenceReplica for the encoder too, such as `chat-encoder`, which claims the InferenceService like the others. The subcommands still leave it out: they read only the engine, the decoder and the router, so the encoder's replica fails the component check on every encoder service, with nothing wrong with the replica.

- `list` shows no encoder rows and adds the `summary` row `REJECTED`. `-o json` and `-o yaml` carry the detail: an `IdentityRejected` issue that names `chat-encoder`, with the rejection reason `Component`.
- `status` and `retry-blocks` refuse `--component encoder` before reading anything, with `component must be engine, decoder, or router`. Run on another component of the same InferenceService, they still note the left-out replica: `retry-blocks` adds an `ID_REJECT` issue row, and `status` an `issue` row `IdentityRejected`.
- `release-held` refuses `--component encoder` too — and on a service with an encoder, it refuses the other components as well, whichever accepted component `--component` names. Its safety checks validate every InferenceReplica that claims the InferenceService, and the encoder's always fails them, so the command exits `1` with `action refused: no exact current valid Held retry block is releasable` while the encoder sits beside at most two other roles. When the service declares all four roles, it exits `1` with `action refused: safety inputs exceed inspection bounds` instead, before those checks run: see [Refusals](#release-held-refusals). On such a service, the way past a held revision is to [release it by annotation](../../guides/roll-out-changes/release-a-held-revision.md#release-by-annotation), which skips the command's checks — OME answers the annotation on the component's InferenceReplica alone, without reading the encoder's — or to change the component's pod template.

The encoder's replica isn't hidden everywhere: [`kubectl ome get ir`](get.md#inferencereplicas-columns) shows every component, so `chat-encoder` appears there with `encoder` in its COMPONENT column. To read the encoder's Instances, read the replica itself, as for a standalone replica above: they're the rows of `status.instanceStatuses` in `kubectl get inferencereplica chat-encoder -n prod -o yaml`.

## `list`

```text
kubectl ome instance list INFERENCESERVICE [flags]
```

`list` shows one row for each Instance of the InferenceService's OMENative components, engine first, then decoder and router, in index order. An [encoder](#the-encoder-never-appears) gets no rows: `list` leaves its InferenceReplica out and adds the `summary` row `REJECTED`. The rows come from the InferenceReplicas' status, so they show what OME last recorded. [`status`](#status) shows the live pods.

### Flags {#list-flags}

| Flag | Default | Description |
| --- | --- | --- |
| `-o`, `--output` | `table` | Output format: table, json or yaml |

Plus the standard kubeconfig flags, such as `-n` and `--context`.

### Output fields {#list-output-fields}

| Column | What it shows |
| --- | --- |
| COMP | The component. |
| IDX/INC | The Instance's [index](../../concepts/omenative/instances.md#index) and [incarnation](../../concepts/omenative/instances.md#incarnation), as `index/incarnation`. |
| PHASE | The [Instance phase](../../concepts/omenative/instances.md#instance-phases): `Pending`, `Creating`, `Ready`, `Updating`, `Restarting`, `Migrating`, `Failed` or `Deleting`. |
| PODS | The Instance's pods as OME last counted them: `serving/available/total`, as [Readiness and availability](../../concepts/omenative/instances.md#readiness-and-availability) defines them. |
| REVS | The revision the Instance runs and the one it's moving to: `running>target`, `>target` before any revision runs, or the running revision alone. A long value keeps its first and last 4 characters, as in `chat...4d2b`. To spot an update, check PHASE and the `O` flag, or run `status`. |
| AOF | Three flags. `A`: the Instance is admitted, with pods and no scheduling gate. `O`: an [operation](../../concepts/omenative/instances.md#operations) is under way. `F`: OME recorded a failure. `-` when a flag is off. |
| EVIDENCE | How current the component's status is. |

EVIDENCE shows one value for each component:

| Value | Meaning |
| --- | --- |
| `OK` | The status is current. |
| `SPARSE` | The status is current, and the indexes have gaps, as after a migration. |
| `EMPTY` | The status is current, with no rows, as for a component scaled to zero. |
| `STALE:<observed>/<generation>` | OME last observed an older generation of the InferenceReplica. The rows still show. |
| `STALE:PARENT` | The InferenceReplica reflects an older generation of the InferenceService. The rows still show. |
| `NOT-OBSERVED` | OME hasn't written status for the InferenceReplica yet. |
| `NOT-REPORTED` | The status counts replicas but lists no Instances. |
| `PARENT-UNAVL` | The InferenceReplica doesn't record which InferenceService generation it reflects. |
| `ROWS-LIMIT` | The component's rows didn't fit in the table, so none of them show. |
| `BAD:<problem>` | The status is invalid. `DUP-COMP`: a second InferenceReplica claims the component. `DUP-IDX`: two rows share an index. Any other problem names the invalid value: `GEN` (generation), `PARENT` (InferenceService generation), `REVISION`, `COUNTS` (pod or replica counts), `PHASE` or `INSTANCE` (index or incarnation). `COUNTS` can appear briefly while a pod stops serving, as during an update. |
| `BAD`, `UNAVAILABLE` | The status is malformed or unavailable, with no more specific value. |

A component with no rows to show gets one row of dashes with its EVIDENCE, such as `NOT-OBSERVED`. A problem with the whole collection adds a last row, `summary`. It shows `SOURCE-UNAVL` (the CLI couldn't list or decode an InferenceReplica), `REJECTED` (it left out an InferenceReplica that failed the identity checks) or `TRUNCATED` (there's more than the table shows). On a service with an encoder, `REJECTED` is the steady state, not a fault: [the encoder's InferenceReplica is always left out](#the-encoder-never-appears). With no rows at all, the table shows one row of dashes with a `summary` value or the overall state: `OK`, `PARTIAL` or `UNAVAILABLE`.

`-o json` and `-o yaml` print every value in full, and every issue behind the EVIDENCE values.

### Examples {#list-examples}

List the Instances of `chat` in `prod`:

```bash
kubectl ome instance list chat -n prod
```

```output
COMP     IDX/INC   PHASE   PODS    REVS          AOF   EVIDENCE
engine   0/1       Ready   1/1/1   chat...ne-a   A--   OK
```

The engine has one Instance, index 0 in its first incarnation. It's `Ready` on the revision `chat-engine-a`, cut to 11 characters, with its one pod serving and available.

When the InferenceService also has a decoder that's updating, and OME hasn't caught up with its latest change, the table looks like this:

```output
COMP      IDX/INC   PHASE      PODS    REVS          AOF   EVIDENCE
engine    0/1       Ready      1/1/1   chat...ne-a   A--   OK
decoder   3/8       Updating   1/1/4   chat...-new   AO-   STALE:3/4
```

The decoder's Instance 3 is in its eighth incarnation and moving from `chat-decoder-old` to `chat-decoder-new`, with an operation under way. One of its four pods is serving and available. `STALE:3/4` means OME last observed generation 3 of the decoder's InferenceReplica, which is now at generation 4.

## `status`

```text
kubectl ome instance status INFERENCESERVICE INDEX --component COMPONENT [flags]
```

`status` shows one Instance: the row OME reports for it, the migrations it takes part in, and its pods with their Warning events. INDEX is the Instance's [index](../../concepts/omenative/instances.md#index), the first number under IDX/INC in `list`. The pod and event rows are live. The phase, revisions, pod counts, conditions, announced markers, operation and last failure are what OME last recorded.

`status` first works out the component's deployment mode, from the `ome.io/deploymentMode` annotation or else, as OME does, from the InferenceService and its runtime. A component in another mode gets the state `NotOMENative`.

`status` finds the Instance's pods by their `ome.io/instance-index` label. When an Instance has more than 16 pods, it shows the 16 most likely to explain a problem, such as pods being deleted or not Ready. It shows the reason and count of each pod's Warning events, but not their messages: `kubectl describe pod` shows those.

### Flags {#status-flags}

| Flag | Default | Description |
| --- | --- | --- |
| `--component` | None | Component: engine, decoder or router (required) |
| `--ome-namespace` | `ome` | Namespace where the OME control plane is installed |
| `-o`, `--output` | `table` | Output format: table, wide, json or yaml |

Plus the standard kubeconfig flags, such as `-n` and `--context`.

### Output fields {#status-output-fields}

The first row, `state`, gives the report's state, the Instance and the component's evidence level, as in `Reported engine[0] evidence=Reported`. The state is one of:

| State | Meaning |
| --- | --- |
| `Reported` | OME reports the Instance on current evidence, and the CLI read everything it looked for. |
| `Partial` | Part of the report is stale, malformed or missing, as when the CLI couldn't read the pods. The `issue` rows say what. |
| `Missing` | The component's InferenceReplica has no row with that index. |
| `NotProjected` | The component has no InferenceReplica that [claims the InferenceService](#which-replicas-the-command-reads). |
| `NotOMENative` | The component doesn't run in OMENative. |
| `Unavailable` | The CLI couldn't read the InferenceReplicas, or has nothing it can use for the component, as when OME hasn't written its status yet. |

The `deployment` and `encoding` rows always show. The others appear when they have a value:

| Field | What it shows |
| --- | --- |
| `deployment` | The deployment mode, how it was set (`source=`), where the CLI read it (`origin=`), and its evidence level. |
| `encoding` | The status encoding, `DenseV1` or `ColumnarV2`, its evidence level, and why it's unavailable, if it is. |
| `instance` | The InferenceReplica, the incarnation, the phase, and whether the Instance is admitted. |
| `revisions` | The revision the Instance runs, and the one it's moving to. |
| `persisted` | The pod counts OME wrote: total, serving and available. |
| `lifecycle` | The Instance's active pod-name slot, 0 or 1 (`activeOrdinal=`), and when it last became Ready (`readySince=`). |
| `condition` | One row for each condition: its type, status, observed generation, evidence level and reason. |
| `announced` | One durable marker for each warning OME has raised once for the Instance, as `reason@episode`, such as `GangSplitRisk@#1`. |
| `operation` | The operation under way: its type, ID, step and retry count. |
| `op target` | The revision the operation moves to, and why. |
| `op timing` | When the operation started, when it last made progress, and its deadline. |
| `op hold` | What holds the operation back and when quota admission last refused one of its pods, as `waiting=<token> refused=<time>`. |
| `op strategy` | The update strategy the operation runs under, such as `SurgeThenDrain`. |
| `op nodes` | The node the operation moves the Instance from, the surge Instance's index, and the target node hints. |
| `failure`, `fail time` | The last failure: the pod, the container, the reason and the exit code, then when OME recorded it. |
| `migration` | One row for each migration of the Instance: its request UUID, its role, the phase, and the source and surge indexes. The role is `Source` for the Instance being moved, `Surge` for its replacement. |
| `pod` | One row for each pod: its name, its runner from the `ome.io/runner` label, its phase, whether it's Ready and serving, restarts, node, and whether it's being deleted. |
| `event` | One row for each Warning event: the pod, the reason and the count. |
| `issue` | One row for each issue code, with a reason when there is one. |

An `announced` marker records that OME has raised a once-only warning: a Warning event an operator needs to read once per episode, not once per reconcile, such as `RepairHeld` when the component's unavailability budget denies a crash-loop repair. The marker's `reason` is the event's reason, and its `episode` names what the warning was about:

- `#` and a number, such as `#1`, is an [incarnation](../../concepts/omenative/instances.md#incarnation): the episode of the standing warnings about the Instance as built, `GangSplitRisk` and `MaybeNoGangScheduler`, and of a warning raised while the Instance ran no operation.
- Any other episode is the ID of the [operation](../../concepts/omenative/instances.md#operations) the warning was about, as the `operation` row prints it after `id=`, such as `update-2-9`.

!!! warning "A marker can outlive its warning"
    OME removes a marker whose episode has ended — the operation finished, or the Instance moved on to a new incarnation — only when it next announces a warning on the Instance, so an old marker doesn't mean its warning still applies. `announced RepairHeld@update-2-9` with no `operation` row says a repair was held during the finished operation `update-2-9`, not that one is held now: the `instance` row's phase, the `operation` row and the `failure` row show what the Instance is doing now.

A marker never carries the event's message, and it stays on the Instance's status row after the event itself is gone. The report keeps at most 16 markers. A marker that doesn't parse as `reason@episode`, looks like a credential, or repeats another is dropped, with an `issue` row `AnnouncementInvalid`; the valid markers still show. When the row records more than 64 markers, none show, and when more than 16 of them are valid, the first 16 in alphabetical order show: either way, the report adds an `issue` row `AnnouncementsTruncated` and marks its summary truncated, the `truncated` row in `-o wide`. `-o wide` also splits each marker into `announcement[N] reason` and `announcement[N] episode` rows, and `-o json` and `-o yaml` list the pairs under `announcements`.

The `op hold` row's `waiting=` names the holds this CLI build recognizes: `QuotaExceeded`, `AdmissionUnavailable`, `NodeUnknown`, `CapacityProvisioning`, `SourceUnrouted`, `Unschedulable`, `PodGroupTerminating` or `Paused`. [Operations](../../concepts/omenative/instances.md#operations) explains each one; for example, an operation holds on `CapacityProvisioning` while an Instance's pods [wait for their TPU slice](../../guides/omenative/provision-tpu-slices.md), and on `AdmissionUnavailable` while the API server can't reach an admission webhook for the operation's pod writes. Any other token shows as `waiting=Unknown`, with an `issue` row `OperationWaitingUnknown` — whether a newer OME wrote it, or OME recorded a wait outside that list, as it does for the two waits below. The report itself carries the normalized value, so `-o wide`, `-o json` and `-o yaml` show `Unknown` too; only the InferenceReplica's own status keeps the raw `waiting`, under `operation` in the Instance's row — read it from the replica itself, as [Which replicas the command reads](#which-replicas-the-command-reads) shows. The `op strategy` row works the same way: it shows `SurgeThenDrain`, `RecreatePod`, `InPlaceIfPossible` or `InPlaceOnly`, and any other value as `Unknown`, with an `issue` row `OperationStrategyUnknown`.

Two waits show that way today. The first, `ReadinessWindow`, is the warm-up wait of [`lifecycle.minReadySeconds`](../../guides/roll-out-changes/pace-rollouts-with-min-ready-seconds.md): in a [`SurgeThenDrain`](../../concepts/architecture/omenative-update-strategies.md#surgethendrain) update of a component with a window, the old pods keep serving until the replacement has stayed Ready for the whole window, and OME records the token once the replacement's pods are all Ready while the window still runs. On a multi-pod Instance, both rows of the surge pair carry it, the source at its `Surge` step and the replacement at `GangSurgeTarget`, so `status` on either index shows the wait; on a one-pod Instance, its one row does. Nothing is wrong: the wait ends when the window elapses, and the old pods can then drain. A replacement pod that stops being Ready restarts the window, and OME removes the token until the pods are all Ready again. Every other hold outranks this one — OME records it only on a row with no other wait, and any other token takes the row from it — so a paused update shows `Paused`, never this wait. The wait stops no clock: the update keeps its original deadline, so the window counts against its `lifecycle.instanceReadyTimeout`.

The second is `RetiredReplacementTerminating`, which OME records when an update that surged a multi-pod Instance retires the replacement gang it built — gives up on it and keeps the source — and the retired gang's pods are still terminating. Until the last of them is gone, both Instances of the pair carry the token, the source holding its kept surge and the replacement at its cleanup step, so `status` on either index shows `op hold waiting=Unknown` with the `OperationWaitingUnknown` issue; the source's `op nodes` row names the surge Instance's index. Nothing is stuck and nothing escalates: the deletion is OME's own, the pods' delete grace bounds it, and the operation's deadline clock keeps running through the wait. OME writes the token alone, so the `failure` row keeps the failure that retired the replacement rather than naming this wait. Once the last pod is gone, one write ends the pair: it removes the replacement's row and clears the source's operation, and the token goes with them.

The default table cuts long values, so the `op timing`, `failure`, `migration` and `pod` rows often lose their last fields. `-o wide` prints every field in full, one to a row. In a `pod` row, `ready` is the pod's Kubernetes Ready condition, and `serving` is the `ome.io/serving` readiness gate that OME sets. `deleting` is `true` when the pod has a deletion timestamp: [Recover stuck deletions](../../guides/omenative/recover-stuck-deletions.md) covers pods that stay that way. Text that looks like a credential shows as `[REDACTED]`.

A migration request can wait in the `Accepted` phase, and its [deadline](../../concepts/omenative/migration-and-transient-scale.md#deadline) keeps running while it waits. A paused rollout is the exception: OME clears the deadline while the pause lasts, and sets a fresh one, a full timeout, when you resume. [`kubectl ome migration`](migration.md) inspects and requests migrations.

### Examples {#status-examples}

Show Instance 0 of the engine of `chat`:

```bash
kubectl ome instance status chat 0 --component engine -n prod
```

```output
FIELD        VALUE
state        Reported engine[0] evidence=Reported
deployment   mode=OMENative source=ServiceSpec origin=LiveRuntime evidence...
encoding     name=DenseV1 evidence=Reported reason=-
instance     chat-engine inc=1 phase=Failed admitted=true
revisions    running=- target=chat-engine-6c4f8b1d
persisted    pods=1 serving=0 available=0
lifecycle    activeOrdinal=0 readySince=-
failure      pod=chat-engine-0-default-0 container=ome-container reason=Er...
fail time    2026-09-14T20:52:31Z
pod          chat-engine-0-default-0 default/Running ready=False serving=F...
event        Pod/chat-engine-0-default-0 reason=BackOff count=21
```

Instance 0 is `Failed` and has never been Ready, so `revisions` names only its target. OME recorded its last failure at `2026-09-14T20:52:31Z`, and its pod has a `BackOff` event with a count of 21. Add `-o wide` to see the cut `failure` and `pod` fields, such as `failure exit code` and `pod[0] restarts`.

## `retry-blocks`

```text
kubectl ome instance retry-blocks INFERENCESERVICE --component COMPONENT [flags]
```

`retry-blocks` shows the revisions that OME is retrying or holding for one component, from its InferenceReplica's `status.retryBlocks`. A revision here is a version of the component's pod template, named `<InferenceService>-<component>-<hash>`, such as `chat-engine-7f9c4d2b`, not a [runtime revision](../../concepts/runtimes/runtime-revisions.md). When updates to a revision fail, OME retries it until its attempts run out, then holds it. Only failures that the revision causes, such as an image that can't be pulled, count as attempts. A held revision stays held until you release it with [`release-held`](#release-held) or change the component's pod template. [How a revision gets held](../../guides/roll-out-changes/release-a-held-revision.md#how-holds-and-releases-work) lists the failures that count and the retry defaults.

### Flags {#retry-blocks-flags}

| Flag | Default | Description |
| --- | --- | --- |
| `--component` | None | Component: engine, decoder or router (required) |
| `-o`, `--output` | `table` | Output format: table, json or yaml |

Plus the standard kubeconfig flags, such as `-n` and `--context`.

### Output fields {#retry-blocks-output-fields}

| Column | What it shows |
| --- | --- |
| COMP | The component. |
| STATE | `BACKOFF` while attempts remain, `RUNNING` (for `RetryInProgress`) while one runs, `HELD` once none remain, or `INVALID` for a state the CLI doesn't know. `ISSUE` marks an issue row. |
| TARGET | The target revision. A name over 14 characters shows as its first 5 characters, `#` and a digest, as in `chat-#4c6a152e`. |
| ATT | The number of attempts started, up to `99+`. |
| NEXT | When the next attempt can start, as `YY-MM-DDThh:mmZ` in UTC, or `-`. |
| REL | `YES` when the block qualifies for `release-held`, `NO` otherwise. |
| REASON | The last failure OME recorded, cut short. On an issue row, the issue's alias. |

The digest isn't the revision's hash, so don't pass it to `release-held`. Take the full name from `-o json`, or use its hash, the last 8 characters of the name.

REL is `YES` only for a valid `Held` block on current status, while nothing is being deleted. `release-held` checks more, so it can still refuse a block marked `YES`, as [Refusals](#release-held-refusals) lists.

Each issue adds a row with `ISSUE` in STATE and an alias in REASON:

| Alias | Meaning |
| --- | --- |
| `STATUS_UNOBS` | OME hasn't written status for the InferenceReplica yet. |
| `STATUS_STALE`, `PARENT_STALE` | OME hasn't caught up with the latest change. Wait, then run the command again. |
| `NO_COMPONENT` | The component has no InferenceReplica that [claims the InferenceService](#which-replicas-the-command-reads). |
| `DUP_COMP` | More than one InferenceReplica claims the component. No blocks show. |
| `COLL_UNAV` | The CLI couldn't list the InferenceReplicas, or couldn't decode one. |
| `ID_REJECT` | The CLI left out an InferenceReplica that fails the [identity checks](#which-replicas-the-command-reads), as [an encoder's replica](#the-encoder-never-appears) always does. |
| `COLL_TRUNC`, `BLOCK_TRUNC` | There are more InferenceReplicas or retry blocks than the CLI reads. |
| `PARENT_MISS`, `PARENT_BAD`, `PARENT_AHEAD`, `OBSGEN_BAD` | The InferenceReplica's `ome.io/parent-generation` annotation or observed generation is missing or invalid. |
| `TARGET_BAD`, `STATE_BAD`, `ATT_BAD`, `TIME_BAD`, `DUP_TARGET` | A block has an invalid or repeated target, an unknown state, no attempts, or times that don't fit together. |

A component with no blocks and no issues shows one row with `EMPTY` in STATE.

`-o json` and `-o yaml` print each block in full, with `releaseEligible` for REL, and a `summary` with the block counts.

### Examples {#retry-blocks-examples}

Show the retry blocks of the engine of `chat`:

```bash
kubectl ome instance retry-blocks chat --component engine -n prod
```

```output
COMP     STATE   TARGET           ATT   NEXT   REL   REASON
engine   HELD    chat-#4c6a152e   3     -      YES   ImagePullB...
```

The engine holds a revision after 3 attempts. `-o json` shows its full name, `chat-engine-7f9c4d2b`, and the full reason, `ImagePullBackOff`. REL shows that the block qualifies for `release-held`, either by that name or by the hash `7f9c4d2b`.

## `release-held`

!!! note "Alpha"
    This command is alpha. Its flags and behavior can change between releases.

```text
kubectl ome instance release-held INFERENCESERVICE [flags]
```

`release-held` asks OME to release one `Held` retry block of a component, so that OME tries the revision again. It sets the `ome.io/release-held-revision` annotation on the component's InferenceReplica to the block's full target revision. OME then removes the Held block, deletes the annotation and goes back to updating the component's Instances to the revision, so fix what made the revision fail first. A paused InferenceService stays paused, and the update waits until you resume it. The command doesn't wait for OME: check with `retry-blocks`, or in a script with [`kubectl ome wait --for=held-revision=unheld`](wait.md#held-revision-unheld). [Release a held revision](../../guides/roll-out-changes/release-a-held-revision.md) walks through a release.

`--revision` takes the block's full target revision, such as `chat-engine-7f9c4d2b`, or its hash, the last 8 characters, such as `7f9c4d2b`. Either way, the annotation gets the full name. Besides the read permissions, `release-held` needs `patch` on `inferencereplicas`.

### Flags {#release-held-flags}

| Flag | Default | Description |
| --- | --- | --- |
| `--component` | None | Component: engine, decoder or router (required) |
| `--dry-run` | `none` | Dry-run mode: none, client or server |
| `--ome-namespace` | `ome` | Namespace where the OME control plane is installed |
| `-o`, `--output` | `table` | Output: table, wide (bounded), json or yaml |
| `--revision` | None | Exact full target revision or eight-lowercase-hex hash (required) |
| `--yes` | `false` | Confirm the exact preview without an interactive prompt |

Plus the standard kubeconfig flags, such as `-n` and `--context`.

### How release-held runs {#how-release-held-runs}

`release-held` follows the [guarded flow](rollout.md#how-the-actions-run) of the rollout actions, with the component's InferenceReplica as its target. Its preview, a `HELD RELEASE PREVIEW` table on stderr, shows the revision with its state and attempts, and the annotation it sets. After you confirm, it reads everything again, even for a client dry run. It has 45 seconds in all, including the time the prompt waits for you. These errors come after you confirm:

| Message | Exit | Meaning |
| --- | --- | --- |
| `held-release preview became stale; inspect instance retry-blocks and retry explicitly` | `3` | Something changed after the preview, or couldn't be read again. Nothing was stored. |
| `guarded held-release rejected; inspect instance retry-blocks` | `3` | The InferenceReplica changed after the CLI read it. Nothing was stored. |
| `held-release request outcome unknown; inspect instance retry-blocks before another explicit request`, or another message with `outcome unknown` | `1` | Any other patch failure, even a permission error. The API server may have stored the annotation. |

After any of these errors, run `retry-blocks` before you try again.

The result depends on the dry-run mode:

| `--dry-run` | `accepted` | `applied` | Message |
| --- | --- | --- | --- |
| `client` | `No` | `No` | `Validated locally; no patch sent.` |
| `server` | `Yes` | `No` | `API dry-run accepted; no changes persisted.` |
| `none` | `Yes` | `Yes` | `API accepted release annotation request; controller release/convergence not observed.` |

`applied` means that the API server stored the annotation, not that OME released the block. `--yes` skips only the prompt, never a check. [Guarded actions](guarded-actions.md) describes the preview, the prompt, the dry-run modes and the ActionResult.

### Refusals {#release-held-refusals}

Like every guarded action, `release-held` refuses an InferenceService that's being deleted, has an unsafe identity, is too large to check safely, or uses multi-cluster placement (alpha). [Target checks](guarded-actions.md#target-checks) lists those messages. It also refuses, changes nothing and exits `1` in these cases:

| Message | Cause |
| --- | --- |
| `action refused: no exact current valid Held retry block is releasable` | One of the causes below the table. |
| `action refused: a release-held mailbox is already present; inspect instance retry-blocks` | An earlier release still waits in the `ome.io/release-held-revision` annotation. See [A release request is already waiting](../../guides/roll-out-changes/release-a-held-revision.md#a-release-request-is-already-waiting). |
| `action refused: active runtime is unavailable, inconsistent or unbound` | The CLI couldn't resolve the runtime that the InferenceService runs, or no component runs in OMENative. Check that `--ome-namespace` names OME's namespace. |
| `action refused: controller safety evidence is stale or inconsistent` | The component's InferenceReplica changed while the CLI read it, or an InferenceReplica's status doesn't decode. Run the command again. |

The first refusal has these causes, likeliest first:

- No block matches `--revision`, or the block that matches isn't `Held`.
- An InferenceReplica of the InferenceService, even another component's, has stale status. Wait for OME to catch up.
- A block on the component's InferenceReplica is malformed, as when its failure time is in the future because your machine's clock runs behind the cluster's.
- An InferenceReplica of the InferenceService fails the identity checks — as [an encoder's replica](#the-encoder-never-appears) always does, so every release on a service with an encoder is refused — or is being deleted, or the component's InferenceReplica lacks `ome.io/controller-write: "true"`.
- The component doesn't run in OMENative, has no InferenceReplica, or is claimed by two InferenceReplicas.

On a service that declares all four roles — the engine, the decoder, the router and the encoder — the release refuses earlier and under a different message: its four `status.components` entries exceed the [target checks'](guarded-actions.md#target-checks) cap of three, so the command refuses with `action refused: safety inputs exceed inspection bounds` before it reads a retry block. Either way, [release the revision by annotation](../../guides/roll-out-changes/release-a-held-revision.md#release-by-annotation) instead: OME answers the annotation without the CLI's caps.

[The command refuses the release](../../guides/roll-out-changes/release-a-held-revision.md#the-command-refuses-the-release) shows how to find out which applies.

### Examples {#release-held-examples}

Run every check and see the preview, without sending the patch:

```bash
kubectl ome instance release-held chat --component engine --revision chat-engine-7f9c4d2b -n prod --dry-run client
```

The preview goes to stderr. After you confirm, the result goes to stdout:

```output
FIELD           VALUE
action          instance release-held
target          InferenceReplica/prod/chat-engine
dry-run         client
accepted        No
applied         No
request-id      -
revision-hash   7f9c4d2b
message         Validated locally; no patch sent.
follow-up       kubectl ome instance retry-blocks chat --component=en...
hint            Use -o json or -o yaml for full values.
```

Release the revision by its hash, without a prompt, as a script would:

```bash
kubectl ome instance release-held chat --component engine --revision 7f9c4d2b -n prod --yes
```

```output
FIELD           VALUE
action          instance release-held
target          InferenceReplica/prod/chat-engine
dry-run         none
accepted        Yes
applied         Yes
request-id      -
revision-hash   7f9c4d2b
message         API accepted release annotation request; controller r...
follow-up       kubectl ome instance retry-blocks chat --component=en...
hint            Use -o json or -o yaml for full values.
```

[Step 2](../../guides/roll-out-changes/release-a-held-revision.md#step-3-submit-the-release) of the guide shows the result as JSON, with every value in full.

## Exit codes

| Code | Meaning | Returned by |
| --- | --- | --- |
| `0` | Success | Every subcommand that finishes, even when a read command prints a partial report. |
| `1` | General error | Every subcommand, for an invalid argument or flag, a failed read, or Ctrl-C. `release-held` also returns it for a refusal, an action you didn't confirm, its 45 seconds running out, or an unknown outcome. |
| `3` | Mutation conflict | `release-held`, when what the preview showed changed before the patch, or couldn't be read again after you confirmed. |

Errors print to stderr as `error: <message>`.

## Related guides

- [Release a held revision](../../guides/roll-out-changes/release-a-held-revision.md)
- [Reset failed Instances](../../guides/omenative/reset-failed-instances.md)
- [Set Instance readiness deadlines](../../guides/omenative/set-instance-readiness-deadlines.md)
- [Change the Instance status encoding](../../guides/omenative/change-the-status-encoding.md)
- [Request an Instance migration](../../guides/scale-and-migrate/request-an-instance-migration.md)
- [Request a transient scale](../../guides/scale-and-migrate/request-a-transient-scale.md)
- [Serve a model on OMENative](../../guides/omenative/serve-a-model-on-omenative.md)
- [Serve a prefill-decode model](../../guides/omenative/serve-a-prefill-decode-model.md)
- [Troubleshoot an InferenceService](../../guides/troubleshoot/troubleshoot-an-inferenceservice.md)
