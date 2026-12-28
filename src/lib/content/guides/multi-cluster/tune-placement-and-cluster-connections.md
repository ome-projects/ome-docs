---
title: Tune placement and cluster connections
description: Set how long a Single placement waits for a lost winning cluster to recover before OME re-places the InferenceService, and learn why a winner that merely can't be read never moves.
status: preview
---

An [InferenceService](../../concepts/serving/inference-services.md) placed with `spec.placement.mode: Single` runs on one workload cluster: the winner of an admission race among the candidates, which keeps the service for as long as it holds it. This guide tunes what happens when the winner loses the service — the grace window `placement.winnerLostGrace`, which OME holds before it re-places the service, one minute by default — and explains why a winner that merely can't be read is never re-placed. It also tunes [the backoff that re-probes a disconnected workload cluster](#pace-the-re-probes-of-a-down-cluster), which decides how long a cluster that comes back waits before the control plane reconnects it, and [the rate limit and per-request timeout on the control plane's requests to each workload cluster](#rate-limit-the-requests-to-a-workload-cluster). The window, the backoff and the limits are settings in the `multicluster` entry of the `inferenceservice-config` ConfigMap; [Configure the controller](../operate-ome/configure-the-controller.md) covers their siblings: [the member read retry](../operate-ome/configure-the-controller.md#retry-a-failed-member-read-within-a-placement-pass), [the status pacing](../operate-ome/configure-the-controller.md#pace-a-placed-services-status-refresh) and [the probes that notice a lost cluster](../operate-ome/configure-the-controller.md#notice-a-lost-workload-cluster-sooner).

Multi-cluster placement is alpha, still in development, and off by default. Its settings can change between releases. You turn it on with the `ome-resources` chart's values `ome.multicluster.enabled` and `ome.multicluster.role`, as [Set up multi-cluster serving](set-up-multi-cluster.md) shows.

<div class="prerequisites" markdown>

- A control-plane cluster with multi-cluster on in the control-plane role, installed with the `ome-resources` chart as the release `ome` in the namespace `ome`. You need Helm and `kubectl` access to it, and the values file that you installed with.
- Workload clusters registered on the control plane as [WorkloadClusters](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-WorkloadCluster). The examples call them `cluster-a` and `cluster-b`.
- An InferenceService placed with `spec.placement.mode: Single`, as [Placement](overview.md#placement) on the overview describes. The examples use `chat` in the namespace `prod`, placed on `cluster-a`.
- `jq`, to read the JSON that OME keeps in ConfigMaps.

</div>

## How a lost winner is re-placed

A `Single` placement writes the service's derived copy onto the nominated candidate clusters, lets each cluster's Kueue gate the copy's pods, and declares the first candidate, in name order, whose copy is admitted the winner. The winner keeps the service, OME removes the copies on the losers, and while the winner's copy stays admitted, nothing re-opens the race.

Three observations count as losing the winner, and each one arms the same grace window:

- **The copy is absent.** A read that reached the winner found no derived copy there — you deleted it, or something else did — or found it being deleted, or found a same-name InferenceService that fails OME's ownership checks.
- **The registration is gone.** The winner's WorkloadCluster was deleted on the control plane.
- **The copy lost admission.** The copy is still there, but it's no longer admitted — its cluster's Kueue took the quota back, for example. A copy that idles at a zero-replica minimum, is still scaling down to one, or hasn't yet applied the plan that sets one, isn't a loss.

From the first reconcile pass that observes one of these, the controller holds placement for the window — `placement.winnerLostGrace`, the controller's built-in one minute unless you set it — and waits for the winner to recover. It holds rather than rewrites: a copy you deleted doesn't come back within the window. While the hold lasts, the service's `PlacementConverged` condition is `False` with the reason `AwaitingWinnerRecovery`, and `status.placement.phase` falls to `Pending` while the copy is absent, or `Admitting` while it holds unadmitted. Watch the condition:

```bash
kubectl get inferenceservice chat -n prod \
  -o jsonpath='{range .status.conditions[?(@.type=="PlacementConverged")]}{.status} {.reason}: {.message}{"\n"}{end}'
```

```output
False AwaitingWinnerRecovery: Waiting for member execution and routing to converge on the accepted allocation
```

A pass that reads the copy admitted again within the window ends the hold, and the winner keeps the service; the next loss starts a fresh window. Once the window has elapsed, the next pass re-opens the race among the eligible candidates — the Ready clusters that the service's affinity matches — and the service lands on whichever of them admits its copy first, which can be the old winner. With no eligible candidate, the hold continues until one appears or the winner recovers.

Two things about the clock:

- It starts when the controller first observes the loss, not when the loss happened, and the re-race starts on the first pass after the window has elapsed. Passes come at the status pacing you've set — every 30 seconds with the chart's defaults, as [Pace a placed service's status refresh](../operate-ome/configure-the-controller.md#pace-a-placed-services-status-refresh) describes — so with every default, a deleted copy re-places after about a minute to a minute and a half.
- It lives in the controller's memory, not in the service's status. A manager restart or a leader change forgets the start, and the next pass that still observes the loss starts the window over. That only ever delays a re-race, never hastens one.

### A winner that can't be read is held, not lost

When a read of the winner fails — the cluster is disconnected or flipped `Ready: False`, the request timed out, its API server answered with an error — the winner's observation is unknown, and the controller holds placement without arming the window, for as long as the reads keep failing. The service doesn't move, whatever `winnerLostGrace` is set to.

The asymmetry is deliberate. A failed read proves nothing about the copy, which may well still be serving behind the network fault, and re-placing on that evidence would put a second live copy of the service on another cluster. Only conclusive evidence re-opens the race: a read that reached the cluster and found the copy gone, or a registration removed on the control plane. [The member read retry](../operate-ome/configure-the-controller.md#retry-a-failed-member-read-within-a-placement-pass) can give a transient failure another read within the pass, and [the connection probes](../operate-ome/configure-the-controller.md#notice-a-lost-workload-cluster-sooner) decide how fast an unreachable cluster shows as `Ready: False` — neither makes a winner that stays unreadable re-place. To move the service off a cluster that's really gone, see [Troubleshooting](#the-service-never-moves-off-an-unreachable-winner).

## Step 1: Set the window

The chart leaves `ome.multicluster.config.placement.winnerLostGrace` empty, and an empty value means the controller's one-minute default. Set it as a positive duration such as `"30s"` or `"5m"`:

- Raise it when a loss you expect to heal can outlast a minute — a pipeline that deletes and recreates the derived copies, or quota that Kueue takes back briefly during maintenance. The cost is recovery time when the loss is real: a winner that never comes back serves nothing for the whole window before the race re-opens.
- Lower it when another candidate should take over fast, and a re-race — new pods, a possible model download on the new cluster — costs you less than the wait.

This example holds a lost winner for 5 minutes:

```yaml title="values.yaml"
ome:
  multicluster:
    enabled: true
    role: control-plane
    config:
      placement:
        memberOperatorNamespace: ome
        winnerLostGrace: "5m"
```

Every control plane also sets `placement.memberOperatorNamespace`, the namespace that OME runs in on the workload clusters: the chart refuses to render the control-plane role without it. Keep your other values in the same file: `helm upgrade` resets the values that aren't in it to the chart's defaults. Upgrade with the chart version that you already run, which `helm list -n ome` shows in its `CHART` column:

```bash
helm upgrade --install ome oci://ghcr.io/moirai-internal/charts/ome-resources \
  --namespace ome --version 1.3.0 -f values.yaml
```

Helm reports that the release `ome` has been upgraded. The `multicluster` entry is in [the list that needs a restart](../operate-ome/configure-the-controller.md#tune-the-config-cache): the manager reads it once, when it starts, so the upgrade's restart applies the change, and a `kubectl` edit to the ConfigMap needs one. Wait for the rollout:

```bash
kubectl rollout status deployment ome-controller-manager -n ome
```

```output
deployment "ome-controller-manager" successfully rolled out
```

Then check the rendered value:

```bash
kubectl get configmap inferenceservice-config -n ome -o jsonpath='{.data.multicluster}' | jq '.placement.winnerLostGrace'
```

```output
"5m"
```

There's no off switch: an empty value is the one-minute default, not zero, and the manager refuses a zero or negative duration at startup, as [Troubleshooting](#the-manager-rollout-doesnt-finish) shows. The closest to re-placing at once is a tiny positive window, such as `"1s"` — and it still gates only conclusive losses, so it doesn't make an unreachable winner move.

## Pace the re-probes of a down cluster

[The connection probes](../operate-ome/configure-the-controller.md#notice-a-lost-workload-cluster-sooner) decide when a cluster is lost: once its grace is spent, a failed probe flips the WorkloadCluster's `Ready` to `False` with reason `ConnectionFailed` and drops the connection. While a cluster is `ConnectionFailed` — flipped after its grace, or down from its first probe — the health interval no longer paces the probes. Each failed probe schedules the next on a backoff that starts at 5 seconds and doubles — 5, 10, 20, 40, 80, 160 seconds — up to a cap, `workloadCluster.reconnectRetryMax`, 320 seconds (5 minutes 20) unless you set it. The early re-probes come faster than the one-minute default health interval, so a short outage reconnects quickly; after about five minutes down, the re-probes settle at one every 320 seconds. Only reachability backs off: the configuration reasons, such as `SecretNotFound` and `BadKubeConfig`, keep the health-interval cadence, since re-probing can't fix them.

Nothing tells the control plane that the cluster has recovered — the next probe discovers it, whenever the pending wait elapses. A cluster that comes back after a long outage therefore sits unnoticed for up to `reconnectRetryMax`, more than five minutes with the default, before the probe that reconnects it. The probe that succeeds flips `Ready` back to `True` with reason `Reachable`, rebuilds the cluster's client and resets the backoff, and the probes return to the health interval. A probe that succeeds while the client can't be rebuilt counts as a failed attempt and stays on the backoff — with the member cache on, that includes a cache that can't finish its first sync within the establish timeout below.

!!! tip "Force a probe now"
    A change to the WorkloadCluster, or to the kubeconfig Secret it names, re-probes at once. To reconnect a recovered cluster without waiting out the backoff, touch its registration:

    ```bash
    kubectl annotate workloadcluster cluster-a reprobe="$(date +%s)" --overwrite
    ```

    ```output
    workloadcluster.ome.io/cluster-a annotated
    ```

Three settings in the `workloadCluster` block of the `multicluster` entry, under `ome.multicluster.config.workloadCluster` in the chart's values, tune this path. The 5-second first step and the doubling are fixed, so the cap is the only part of the re-probe schedule you set:

| Setting | Chart default | What it does |
| --- | --- | --- |
| `reconnectRetryMax` | `""` | Caps the wait between re-probes of a `ConnectionFailed` cluster. Empty falls back to 320 seconds. It also caps the wait between the status funnel's attempts to re-open a member watch that broke. |
| `establishInitial` | `""` | Bounds one attempt to open a cross-cluster watch: an attempt that doesn't finish in time is abandoned and retried. Empty falls back to 1 minute. The same budget bounds the member cache's first sync when a cluster connects. |
| `establishMax` | `""` | Caps the watch-establish timeout, which doubles with each consecutive failure — 1, 2, 4, 8, then 10 minutes with the defaults. Empty falls back to 10 minutes. |

The establish pair has work to do only when `workloadCluster.cacheEnabled` is `true`: the member cache and the watch funnels exist only then. With the chart's default `cacheEnabled: false`, reads stay live and there are no cross-cluster watches to establish, so `reconnectRetryMax` is the setting that bounds how long a recovered cluster waits. This example bounds that wait to a minute:

```yaml title="values.yaml"
ome:
  multicluster:
    enabled: true
    role: control-plane
    config:
      placement:
        memberOperatorNamespace: ome
      workloadCluster:
        reconnectRetryMax: "60s"
```

With the cap at a minute, a down cluster is re-probed after 5, 10, 20 and 40 seconds, then every minute, and a recovered one reconnects within a minute of coming back. Raise the cap instead when registrations stay down for long stretches by design — a cluster parked for maintenance — and you'd rather probe them rarely; the cost is a longer worst-case wait before a recovered cluster serves again.

!!! warning "A probe of a down cluster can hang"
    A re-probe is one `/version` request, but against an address that drops packets rather than refusing them, it hangs until its timeout — [`workloadCluster.perCallTimeout`](#rate-limit-the-requests-to-a-workload-cluster), or the health interval when that's empty — and the controller works through its probes one at a time. A tight cap while several clusters are down keeps that one worker busy and delays every cluster's probes, so lower the cap to tens of seconds, not to seconds.

Upgrade with your values file and wait for the rollout, as [Step 1](#step-1-set-the-window) shows — the `multicluster` entry is read once, at startup, so the change needs the manager restart. Then check the rendered value:

```bash
kubectl get configmap inferenceservice-config -n ome -o jsonpath='{.data.multicluster}' | jq '.workloadCluster.reconnectRetryMax'
```

```output
"60s"
```

There's no off switch here either: an empty value means the built-in default, and the manager refuses a stated value that isn't a positive duration at startup, with `invalid multi-cluster configuration: workloadCluster.reconnectRetryMax: "0s" must be positive` — see [Troubleshooting](#the-manager-rollout-doesnt-finish). And none of this moves the service: however fast the re-probes come, [a winner that can't be read is held, not lost](#a-winner-that-cant-be-read-is-held-not-lost).

## Rate-limit the requests to a workload cluster

Placing a service writes its derived copy through a client that the control plane builds for each workload cluster from the registration's kubeconfig, and the status reads and the removals on the losers go through the same client: every request to `cluster-a`, for every service, through `cluster-a`'s one client. Three more settings in the `workloadCluster` block tune those clients:

| Setting | Chart default | What it does |
| --- | --- | --- |
| `clientQPS` | `0` | The steady request rate to the cluster's API server, in requests a second. A number, not a quoted string. Zero — or any value that isn't positive — keeps client-go's default of 5. |
| `clientBurst` | `0` | How many requests can go at once before the `clientQPS` rate applies. Zero keeps client-go's default of 10. |
| `perCallTimeout` | `""` | Bounds one request to the cluster, at the client, under whatever deadline the request already carries. Empty sets no client-level timeout. |

The limits are per cluster, and they protect the members: each cluster's client has its own budget, so a fleet of ten clusters can take ten times the rate, but every service placed on one cluster draws from that cluster's bucket. The client-go defaults are low for a control plane that fans out — when many services place or refresh status at once, their passes queue behind one cluster's 5-a-second budget while the member's API server sits idle. Raise the pair together; you can also set one alone, and the other keeps its default.

Don't confuse them with the manager's local limits: the `--kube-api-qps` and `--kube-api-burst` flags cap the manager's clients for its own cluster's API server, as [Tune reconcile throughput](../operate-ome/configure-the-controller.md#tune-reconcile-throughput) describes, and raising one pair does nothing for the other. A throttled request shows in the manager's log either way, in the `Waited before sending request` lines that [Tell whether the manager is throttled](../operate-ome/configure-the-controller.md#tell-whether-the-manager-is-throttled) greps for: each line carries the request's URL, so a workload cluster's address in it points at these limits, and the local API server's address points at the flags.

`perCallTimeout` is the backstop under every deadline. Placement's reads, applies and deletes each carry their own per-cluster deadline — `placement.fanoutTimeout`, 10 seconds when it's empty, which [Retry a failed member read within a placement pass](../operate-ome/configure-the-controller.md#retry-a-failed-member-read-within-a-placement-pass) covers — and the client-level timeout caps a single request underneath, so the tighter of the two wins. It's also the budget for one reachability probe: only while it's empty does the health interval bound a probe instead, as [the warning above](#pace-the-re-probes-of-a-down-cluster) says. Empty leaves the callers' deadlines as the only bound.

With the member cache on (`workloadCluster.cacheEnabled: true`), the cache's informers inherit the limits: `clientQPS` and `clientBurst` pace their lists and watches like any other request. `perCallTimeout` they take apart rather than inherit — a client-level timeout would expire a healthy long-lived watch over and over — so the cache drops it from its own client, keeps it as the deadline on each of its lists, and bounds opening a watch with `establishInitial` from the table above.

This example raises each cluster's budget to 50 requests a second, with bursts of 100, and caps one request at 15 seconds:

```yaml title="values.yaml"
ome:
  multicluster:
    enabled: true
    role: control-plane
    config:
      placement:
        memberOperatorNamespace: ome
      workloadCluster:
        clientQPS: 50
        clientBurst: 100
        perCallTimeout: "15s"
```

Upgrade with your values file and wait for the rollout, as [Step 1](#step-1-set-the-window) shows — the `multicluster` entry is read once, at startup, and the restarted manager builds every cluster's client with the new limits. Then check the rendered values:

```bash
kubectl get configmap inferenceservice-config -n ome -o jsonpath='{.data.multicluster}' \
  | jq '.workloadCluster | {clientQPS, clientBurst, perCallTimeout}'
```

```output
{
  "clientQPS": 50,
  "clientBurst": 100,
  "perCallTimeout": "15s"
}
```

The manager refuses a stated `perCallTimeout` that isn't a positive duration at startup, like the block's other durations — see [Troubleshooting](#the-manager-rollout-doesnt-finish). The two numbers get no such check: a zero or negative `clientQPS` or `clientBurst` quietly keeps the client-go default.

## Troubleshooting

### The manager rollout doesn't finish

With an unusable duration anywhere in the block — `winnerLostGrace`, `reconnectRetryMax` or any of their siblings — the new controller pods exit when they start, and `kubectl rollout status` fails with `deployment "ome-controller-manager" exceeded its progress deadline`. Find the value in the controller's log, where the message names the key and the rule:

```bash
kubectl logs -n ome -l control-plane=ome-controller-manager --tail=-1 | grep 'invalid multi-cluster configuration'
```

- A duration without a unit gives `invalid multi-cluster configuration: placement.winnerLostGrace: "5" is not a duration (use forms like "30s", "5m")`.
- A zero or negative duration gives `invalid multi-cluster configuration: placement.winnerLostGrace: "0s" must be positive`.

Fix the value in your values file, and run `helm upgrade` again.

### The service never moves off an unreachable winner

The winner's cluster is down, [`kubectl ome cluster status`](../../reference/kubectl-ome/cluster.md) shows its `Ready` as `False` with the reason `ConnectionFailed`, and the InferenceService stays put however long you wait. That's the held state that [A winner that can't be read is held, not lost](#a-winner-that-cant-be-read-is-held-not-lost) describes, working as designed.

To re-place the service while the cluster is unreachable, delete the winner's WorkloadCluster. Removing the registration is conclusive — the cluster leaves the fleet — so it arms the window, and the race re-opens among the remaining candidates once the window elapses:

```bash
kubectl delete workloadcluster cluster-a
```

```output
workloadcluster.ome.io "cluster-a" deleted
```

!!! warning "The copy on the unreachable cluster stays"
    Deleting the registration also deletes the control plane's way to reach the cluster, so the derived copy there isn't removed. When the cluster comes back, that copy can serve again, beside the new winner's. Plan its cleanup before you delete the registration.

## Next steps

- [Multi-cluster overview](overview.md): the parts of multi-cluster serving, and the placement modes.
- [Retry a failed member read within a placement pass](../operate-ome/configure-the-controller.md#retry-a-failed-member-read-within-a-placement-pass): re-read a member within the pass after a transient failure.
- [Notice a lost workload cluster sooner](../operate-ome/configure-the-controller.md#notice-a-lost-workload-cluster-sooner): tune the probes that flip a WorkloadCluster's `Ready` and disconnect it.
- [`kubectl ome placement`](../../reference/kubectl-ome/placement.md): where an InferenceService is placed, and the state of each candidate.
