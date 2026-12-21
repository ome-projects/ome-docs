---
title: Traffic map
description: "A TrafficMap is the alpha routing table that OME writes for a multi-cluster InferenceService: each workload cluster's share of the requests, and the reasons behind it."
status: preview
since: v1.3
---

[Placement](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-PlacementSpec) decides which [workload clusters](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-WorkloadCluster) run a multi-cluster [InferenceService](../serving/inference-services.md). Multi-cluster placement and routing are alpha, still in development, and off by default. With routing on, OME writes a TrafficMap that gives each of those clusters a weight. A publisher writes the weights into your global gateway, by default as a [Gateway API](https://gateway-api.sigs.k8s.io/) HTTPRoute. Read the map to see why a cluster gets less traffic, or none, and whether the publisher has written the latest weights.

## Turn on routing

Routing runs only on the control-plane cluster, and it's off by default. Turn it on in that cluster's `ome-resources` values:

```yaml
ome:
  multicluster:
    enabled: true
    role: control-plane
    config:
      placement:
        memberOperatorNamespace: ome
      routing:
        enabled: true
```

`placement.memberOperatorNamespace` is the namespace that OME runs in on the workload clusters, `ome` here. Every control plane needs it: the chart refuses to render the control-plane role without it, as [Opt in to capacity-based placement](../../guides/operate-ome/configure-the-controller.md#opt-in-to-capacity-based-placement) explains. `helm upgrade` restarts the manager to apply the values. If you edit the `inferenceservice-config` ConfigMap instead, restart the manager yourself.

Routing then writes the maps. To publish them to your gateway, set the `endpoint` values in [Publish a global endpoint](../../guides/multi-cluster/publish-a-global-endpoint.md#step-1-configure-publishing). Until you do, `Published` is `False` with reason `Withdrawn`.

OME writes a map, with the same name and namespace, for each InferenceService that sets `spec.placement` — set at create and [fixed for the life of the service](#placement-is-fixed-at-create). The obsolete annotations `ome.io/accelerator-requirements` and `ome.io/cluster-selector` don't opt a service in: OME rejects them on write, and a stored InferenceService that still carries one gets no map, only a `validate placement intent:` error in the manager's log. See [When the map stops updating](#where-it-comes-from). To opt an InferenceService out, set `spec.routing.enabled: false`. Setting it to `true` doesn't turn routing on when the installation has it off.

OME deletes the map when the InferenceService stops being routed, for example because you turn routing off. When you delete the InferenceService, the finalizer `ome.io/trafficmap-publisher` holds the map until the publisher has removed the route. Placement keeps the InferenceService's copies on the workload clusters until the map is gone.

## Placement is fixed at create

Choose a service's placement when you create it: `spec.placement.mode` is fixed for the life of the InferenceService. The InferenceService validator refuses an update that names another mode, adds a `spec.placement` block to a service created without one, or removes the block, with `spec.placement.mode is fixed for the life of the service and cannot change from Split to All; delete and recreate the service to place it another way`. The refusal names both modes, a missing block as `unset (no spec.placement block)` and a block without a mode as `unset` — the rule reads both as no mode. An update that keeps the mode isn't refused by this rule: the `clusterAffinity` terms and the `split` counts stay editable.

The validator enforces the rule whether or not the installation is multi-cluster: adding `spec.placement` to a live service is refused on a single-cluster installation too. The one cluster without the validator is the control-plane cluster, where [the control-plane role turns it off](../../reference/operate-ome/controller-manager-flags.md#what-the-control-plane-role-turns-off): nothing refuses the edit there, and the mode is fixed all the same — delete and recreate the service there too.

To move a running service onto multi-cluster placement, off it, or to another mode, delete the InferenceService and recreate it with the `spec.placement` you want. Placement reads only the control-plane cluster's InferenceServices, so a service that moves onto it from another cluster is recreated on the control-plane cluster, with the block.

## Placement needs OMENative

Placed services run only on [OMENative](../omenative/overview.md): placement doesn't place a service on a workload cluster where the service's engine, or any other component, resolves to another [deployment mode](../architecture/deployment-modes.md), such as RawDeployment, the mode of a single-pod component that nothing opts in. Set `spec.deploymentMode: OMENative` on each InferenceService that you place, as [the example below](#how-a-split-placement-divides-the-replicas) does. Placement works out the mode with each workload cluster's own runtime, and a runtime that declares another mode for a component, in the `ome.io/deploymentMode` annotation of that component's config, wins over the field: see [How OME resolves the mode](../architecture/deployment-modes.md#how-ome-resolves-the-mode). The catalog runtimes declare none.

The InferenceService's `PlacementBackendReady` condition reports the check:

| Status | Reason | When |
| --- | --- | --- |
| `True` | `OMENativeResolved` | Every component resolves to OMENative on every workload cluster that placement checked. |
| `False` | `UnsupportedPlacementBackend` | A component resolves to another mode on a cluster. The message names the cluster, the component and the mode, such as `cluster "cluster-b" backend: unsupported multicluster backend: multicluster placement requires OMENative engine; resolved backend is "RawDeployment"`. |
| `Unknown` | `BackendUnknown` | Placement couldn't resolve a cluster's runtime, for example because the runtime isn't there. The message names the cluster and the error. |

## Read a TrafficMap

The examples use the InferenceService `llama-chat` in `llama-demo`, placed in mode `Split` on the workload clusters `cluster-a` and `cluster-b`.

To see a map, run `kubectl get trafficmap`, or its short names `tm` and `tmap`, on the control-plane cluster:

```bash
kubectl get trafficmap llama-chat -n llama-demo
```

```output
NAME         MODE    PUBLISHED   ROUTABLE   OVERRIDE   REASON     AGE
llama-chat   Split   True        True       False      Routable   3h
```

`MODE` is the InferenceService's placement mode: `Single` runs it on one cluster, `All` on every cluster that admits it, and `Split` divides the service's replicas across clusters, in the shares that [its placement weights set](#how-a-split-placement-divides-the-replicas). The other columns come from the map's [conditions](#conditions).

[`kubectl ome get trafficmaps`](../../reference/kubectl-ome/get.md#trafficmaps-columns) lists the maps too, with their entry counts. `-o wide` adds the route and whether the publisher is current.

This is the map with four replicas ready on `cluster-a` and two on `cluster-b`, without its conditions and `status.publisher`:

```yaml
apiVersion: ome.io/v1beta1
kind: TrafficMap
metadata:
  name: llama-chat
  namespace: llama-demo
  generation: 4
spec:
  service: llama-chat
  mode: Split
  observedISVCGeneration: 7
  entries:
    - cluster: cluster-a
      endpoint: http://llama-chat.llama-demo.cluster-a.example.com
      weight: 2
      healthy: true
      capacity:
        allocated: 4
        ready: 4
        source: ControlPlane
    - cluster: cluster-b
      endpoint: http://llama-chat.llama-demo.cluster-b.example.com
      weight: 1
      healthy: true
      capacity:
        allocated: 2
        ready: 2
        source: ControlPlane
status:
  sourceUID: 0f8e2c1a-5b7d-4e39-9c61-2d4a8b3f7e10
  published: true
  observedTrafficMapGeneration: 4
  gatewayRef:
    group: gateway.networking.k8s.io
    kind: HTTPRoute
    name: llama-chat-global
    namespace: llama-demo
```

Each entry is a home of the InferenceService: a workload cluster that has admitted it and reports an endpoint for it. Condition reasons call the entries homes, as in `AllHomesUnready`. The entries hold these fields:

| Field | What it holds |
| --- | --- |
| `cluster` | The WorkloadCluster's name. |
| `endpoint` | The URL of the InferenceService's copy on that cluster. |
| `weight` | The cluster's share of the requests, relative to the other entries, from 0 through 1,000,000. |
| `healthy` | `true` when the cluster can serve and no probe gates it: a ready replica or, when `reportedWeight` is set, a positive `reportedWeight` in place of the ready-replica test. A healthy entry can still have weight 0. |
| `capacity.allocated` | The replicas that placement admitted on the cluster, lowered to `capacity.reported` when that's lower. When `reportedWeight` is set, it's diagnostic only. |
| `capacity.ready` | The ready replicas, from the control plane's reads of the cluster: [a cluster it can't read](#a-cluster-the-control-plane-cant-read) keeps its last count only for the observation grace. They cap the weight unless `reportedWeight` is set. |
| `capacity.factor` | The capacity factor, present only when you set one and no `reportedWeight` replaces it: a reported weight already includes the hardware. |
| `capacity.source` | `Endpoint` when a capacity report lowered `allocated` or `reportedWeight` is set, otherwise `ControlPlane`. |
| `capacity.reported` | While capacity polling is on in `Ceiling` mode: the ceiling that the cluster reports, kept even when it's too high to lower `allocated`. See [Watch the capacity state](../../guides/multi-cluster/tune-routing-capacity-polling.md#step-3-watch-the-capacity-state). |
| `capacity.reportedWeight` | While capacity polling is on in [Reported mode](../../guides/multi-cluster/tune-routing-capacity-polling.md#reported-mode): the cluster's accepted report, which replaces its replica-based weight. OME applies a positive report only while the cluster has a ready replica, so missing means no current report — or a current positive report held for readiness, which `capacity.fallbackReason` names. `"0"` means the cluster reports that it can serve nothing; a zero report applies with or without ready replicas. |
| `capacity.guaranteedReplicas` | In [StaticWeights mode](../../guides/multi-cluster/tune-routing-capacity-polling.md#staticweights-mode): the replicas the cluster is guaranteed — the engine and decoder `maxReplicas` its copy gets — which replace its live counts as the weight's basis while it has a ready replica. `0` holds the weight at 0. Missing means OME couldn't work the count out, and the entry keeps its replica-based weight, with `capacity.fallbackReason` naming the error. |
| `capacity.fallbackReason` | While capacity polling is on: why the cluster has no current report — or, in Reported mode, that a current positive report waits for a ready replica, which doesn't turn `CapacityFallback` `True`. See [A home falls back to its admitted replicas](../../guides/multi-cluster/tune-routing-capacity-polling.md#a-home-falls-back-to-its-admitted-replicas). In [StaticWeights mode](../../guides/multi-cluster/tune-routing-capacity-polling.md#staticweights-mode), which polls nothing, why OME couldn't work out the cluster's guaranteed count. |
| `probe` | The routing health probe's last verdict for the cluster, present once a configured probe has run. See [Check the probe state](../../guides/multi-cluster/routing-health-probes.md#step-3-check-the-probe-state). |
| `drainRefs` | The IDs of the drains that hold the cluster at weight 0. |

The map leaves out `allocated` and `ready` when they're 0. [`TrafficMapEntry`](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-TrafficMapEntry) in the API reference describes every field.

With capacity polling in [Reported mode](../../guides/multi-cluster/tune-routing-capacity-polling.md#reported-mode), `spec.capacityMode` is `Reported`; unset means `Ceiling`. The mode binds the publisher too: a table in which any entry carries a `reportedWeight` is published at once, and the gateway's earlier weights never replace it, so a cluster that reports 0 loses its traffic right away. Without one, the publisher follows the same rules as in `Ceiling` mode, where [a fallback-capable publisher can keep the gateway's last positive weights](#publicationfallback) while an all-zero table can still be the control plane's own replica counts lagging behind. In [StaticWeights mode](../../guides/multi-cluster/tune-routing-capacity-polling.md#staticweights-mode), `spec.capacityMode` is `StaticWeights`: each entry weighs its `capacity.guaranteedReplicas`, nothing polls, and the publisher follows the same rules as in `Ceiling` mode.

Treat the map as read-only: OME undoes a hand edit right away.

## How OME sets the weights

OME works out an entry's weight in five steps:

1. It counts the replicas that can serve: the lower of `capacity.allocated` and `capacity.ready`, times the cluster's capacity factor, which is 1 unless you set one. In [Reported mode](../../guides/multi-cluster/tune-routing-capacity-polling.md#reported-mode), a cluster with a `capacity.reportedWeight` uses it instead, as it is: no replica count caps it, and no factor scales it. In [StaticWeights mode](../../guides/multi-cluster/tune-routing-capacity-polling.md#staticweights-mode), a cluster with a `capacity.guaranteedReplicas` counts it instead, times the factor: one ready replica earns the whole count, and without one the cluster gets 0. For an InferenceService with an engine and a decoder, both counts are the lower of the two [components'](../serving/inference-services.md#components) counts; when [a Split's weights](#how-a-split-placement-divides-the-replicas) give the clusters different mixes, a decoder count is first scaled to its engine equivalent in the service's engine-to-decoder ratio, rounded down.
2. An entry that a routing health probe gates gets 0, with one exception that [Routable](#routable) describes.
3. It reduces the weights to their smallest whole-number ratio, so 4 and 2 become 2 and 1. A weight can't go above 1,000,000: the bound on [the entry's `weight` field](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-TrafficMapEntry), which matches the largest weight a Gateway API backend takes, so [the publisher](#published) applies the weights verbatim. When the reduced ratio's largest weight is above the bound, OME scales every weight down so the largest is exactly 1,000,000 and rounds the other positive weights up: no positive weight scales to 0, and a weight of 0 stays 0. A ratio of 3,000,000,000 to 1 publishes as 1,000,000 and 1 — the clusters keep their order, and the small cluster keeps at least weight 1, above its exact share.
4. An entry whose cluster placement is draining gets 0. See [A placement move drains a cluster first](#a-placement-move-drains-a-cluster-first).
5. An entry that a drain holds gets 0. The other weights stay as they are.

Divide a weight by the sum of the weights for its share: in the example, `cluster-a` gets two thirds of the requests.

Five settings change the weights:

| Setting | What it does | How to use it |
| --- | --- | --- |
| Placement weights | In mode `Split`, set each cluster's share of the replicas — the counts the steps above start from. | [How a Split placement divides the replicas](#how-a-split-placement-divides-the-replicas) |
| Capacity factor | Counts a cluster's replicas for more or less. | [Weight traffic for heterogeneous clusters](../../guides/multi-cluster/weight-traffic-for-heterogeneous-clusters.md) |
| Capacity polling | Can lower a cluster's `capacity.allocated` to what the cluster reports — or, in Reported mode, replace its count with the report. Its StaticWeights mode polls nothing, and weighs the cluster by its guaranteed replicas. | [Tune routing capacity polling](../../guides/multi-cluster/tune-routing-capacity-polling.md) |
| Routing health probe | Holds a cluster at 0 after repeated failures. | [Configure routing health probes](../../guides/multi-cluster/routing-health-probes.md) |
| Drain | Holds a cluster at 0, whatever its capacity. | [Drain a workload cluster](../../guides/multi-cluster/drain-a-workload-cluster.md) |

## How a Split placement divides the replicas

A `Split` placement divides the engine's replicas across the matched clusters, and each cluster's share sets the replicas behind its entry's `capacity.allocated` and `capacity.ready` — the counts [the weights above follow](#how-ome-sets-the-weights). Without weights, the count is fixed — [`split.replicas`](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-SplitSpec), or the engine's `minReplicas` when `split.replicas` is unset — and every matched cluster gets an equal share. To divide it unevenly, set [`weights`](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-ClusterAffinityWeights) on the [`clusterAffinity` terms](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-ClusterAffinityTerm). Weights replace the `split` block: the API server rejects a placement that sets both, with `clusterAffinity weights are allowed only in Split and replace spec.placement.split; remove split` — the same message refuses `weights` in any other mode. See [What the validator refuses](#what-the-validator-refuses).

Each weight is a [replica ratio](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-ReplicaRatio), an object with two sides, each 1 or more: `min` divides the service's `minReplicas` and `max` divides its `maxReplicas` across the clusters, and an omitted side counts as 1. With weights there is no `split.replicas`: the count the `min` side divides is the engine's `minReplicas`, which must be positive. This service is split 2:1 and gets [the map above](#read-a-trafficmap), four replicas on `cluster-a` and two on `cluster-b`:

```yaml title="llama-chat.yaml"
apiVersion: ome.io/v1beta1
kind: InferenceService
metadata:
  name: llama-chat
  namespace: llama-demo
spec:
  deploymentMode: OMENative
  model:
    name: llama-3-1-8b-instruct
  runtime:
    name: srt-llama-3-1-8b-instruct
  engine:
    minReplicas: 6
    maxReplicas: 6
  placement:
    policy: ClusterAffinity
    mode: Split
    clusterAffinity:
      - matchFields:
          - key: metadata.name
            operator: In
            values: [cluster-a]
        weights:
          default:
            min: 2
            max: 2
      - matchFields:
          - key: metadata.name
            operator: In
            values: [cluster-b]
        weights:
          default:
            min: 1
            max: 1
```

Ratios have no upper bound: `min: 4` and `min: 2` divide the same way as `2` and `1`. A term weighs every cluster it matches, and once any term weighs a component, a cluster matched by several terms adds their ratios, side by side — a matching term that gives the component none contributes `{min: 1, max: 1}`. Each side's shares come out in whole replicas: each cluster gets its share rounded down, and the replicas left over go to the largest remainders, ties to the first cluster by name. A `min` share small enough to round to zero leaves the cluster with nothing, and its weights go unused — [the condition below](#the-placementcomponentshares-condition) names them.

The two sides are a cluster's replica band: on each cluster's copy, a component's `minReplicas` is its `min`-side share and its `maxReplicas` is its `max`-side share of the service's `maxReplicas`, never below the `min`-side share, so an autoscaler there can run the component inside its band. A component whose service spec declares no `maxReplicas` is fixed at its `min`-side share. In the example the sides match and the service's `maxReplicas` equals its `minReplicas`, so each copy is fixed at its share, four and two.

When the raise applies — a cluster whose `max`-side share falls below its `min`-side share — that copy is fixed at the `min`-side share, and the members' `maxReplicas` add up to more than the service's: the other clusters keep their full `max`-side shares, so their autoscalers can run the fleet above the service's declared maximum. OME records a `SplitCeilingRaised` Warning event on the control-plane cluster's InferenceService, naming each raised copy and the overshoot. Split a service's 8 engines, `minReplicas` and `maxReplicas` both, by `{min: 3, max: 1}` on `cluster-a` and `{min: 1, max: 3}` on `cluster-b`: the `min` side gives `cluster-a` 6 engines, the `max` side gives it 2, and the event reads `engine maxReplicas on cluster cluster-a raised from 2 to its minReplicas 6; the members' maxReplicas add up to 12, 4 more than the service's maxReplicas 8`. A plan with several raises gets one event, components in order and clusters by name. The event is advisory — the shares are what the ratios set, and nothing holds the plan — and placement records it once per accepted plan, not once per pass; a controller whose cache lags can rarely repeat it. A change that makes a new plan, such as new ratios or replica bounds in the spec, or another set of matched clusters, records it again.

The accepted plan records the ratios it divided by, so the shares don't follow a cluster relabeling that placement hasn't accepted: the engine's `min` ratio is in the cluster's [`allocation.minWeight`](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-CandidateAllocationStatus) and its `max` ratio in `allocation.maxWeight` — each the sum over the cluster's matching terms — and the other components' are in `allocation.componentMatches`, with the same fields per component. The deprecated `allocation.weight` repeats `minWeight`, and `maxWeight` is written only when the terms set weights. To read the accepted ratios and shares:

```bash
kubectl get inferenceservice llama-chat -n llama-demo \
  -o jsonpath='{range .status.placement.candidates[*]}{.cluster} min={.allocation.minWeight} max={.allocation.maxWeight} replicas={.allocation.desiredReplicas}{"\n"}{end}'
```

```output
cluster-a min=2 max=2 replicas=4
cluster-b min=1 max=1 replicas=2
```

### Each component's share

A `weights` block weighs each component by name, with `default` for every component the term doesn't name. For a component the block doesn't cover, a term falls back:

| Component | A term's ratio for it |
| --- | --- |
| Engine | `weights.engine`, then `weights.default`. |
| Decoder | `weights.decoder`, then `weights.default`, then the engine's. |
| Router | `weights.router`, then `weights.default`, then the engine's. |

A component takes the first ratio in its row whole, both sides: a `decoder` ratio that sets only `min` leaves the decoder's `max` at 1 — it doesn't take `default`'s.

The engine is the unit placement counts, so its shares are the split itself; a service without an engine counts decoders instead. The other components divide their own counts over the clusters that hold engines, each of those clusters getting at least one — a count smaller than their number [holds the plan](#a-cap-on-each-clusters-share), as a share above its cap does:

- **The decoder follows the engine's shares.** Its count — `decoder.minReplicas`, or one decoder for each engine replica when it's unset — divides in proportion to the engine's shares when the decoder has no weights of its own, and also when its `min` ratios are proportional to the engine's: decoder `min` ratios of `6` and `3` beside engine `min` ratios of `2` and `1` still follow. Only `min` ratios in a different proportion split it independently.
- **The router divides by default.** When no term sets `weights`, placement divides `router.minReplicas` across the clusters in the engine's shares; when a term sets `weights.default` or `weights.router`, it divides by the router weights above. Either way the validator requires a positive `router.minReplicas`. Only `weights` that name just the engine or the decoder keep the full router policy on every cluster, `router.minReplicas` to `router.maxReplicas` on each.

Without weights, when `split.replicas` sets a count other than `engine.minReplicas`, a declared `decoder.minReplicas` and a divided `router.minReplicas` scale with it, in their declared ratio to `engine.minReplicas`, rounded up.

A decoder split by its own weights gives the clusters different engine-to-decoder mixes. Each entry's `capacity.allocated` and `capacity.ready` then count what the cluster can serve in the service's own engine-to-decoder ratio: a cluster rich in engines but short of decoders counts fewer replicas than it has engines, and its weight drops with them.

### A cap on each cluster's share

[`split.maxPerCluster`](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-SplitCeilings) caps how many replicas of each component one cluster runs — in a split without weights, the only kind that can carry a `split` block. In a split with weights, [each cluster's ceiling is its `max`-side share instead](#how-a-split-placement-divides-the-replicas). It's a map with one cap per component: `engine`, `decoder` and `router` each cap the named component, and `default` caps every component the map doesn't name. A component takes its own key, then `default`; a component with neither takes the primary component's cap — the engine's, or the decoder's when there is no engine — scaled by its ratio of minimums and rounded up. The API server rejects an empty map and a cap below 1.

A cap is the cluster's autoscaling room: on each cluster's copy, the component's `minReplicas` is its share and its `maxReplicas` is the cap, so an autoscaler there can run the component above its share. A component with no cap, by any of the rules above, is fixed at its share — `minReplicas` and `maxReplicas` both. [A held floor](#a-shrinking-share-holds-until-its-replacements-are-ready) above a lowered cap keeps the copy's `maxReplicas` at the floor until the floor falls.

For a service with engine and decoder minimums of 6 and a router minimum of 2, split equally across `cluster-a` and `cluster-b`, `maxPerCluster: {engine: 5}` caps the engine at 5 on each cluster, the decoder at 5 — the engine's cap in their ratio of minimums, 5 × 6/6 — and the routers at 2, 5 × 2/6 rounded up. `cluster-a`'s copy then runs its engine between its share of 3 and the cap of 5.

A share above its cap isn't trimmed to fit: placement holds the whole plan. A share exists only once placement divides the count over the matched clusters, so no validator catches the conflict on apply; the refusal comes from placement, which accepts no new plan, and the clusters keep the shares of the last accepted one. The service's `PlacementConverged` condition turns `False` with reason `AllocationUnresolved`, and its message names the share over its cap — for an engine share, in the form `cluster "cluster-a" target 3 exceeds per-cluster limit 2`. A decoder cap of 2 on the same service holds its plan like this:

```bash
kubectl get inferenceservice llama-chat -n llama-demo \
  -o jsonpath='{range .status.conditions[?(@.type=="PlacementConverged")]}{.status} {.reason}: {.message}{"\n"}{end}'
```

```output
False AllocationUnresolved: decoder share 3 on cluster "cluster-a" exceeds its ceiling of 2 replicas from split.maxPerCluster
```

A service created with an over-cap plan places nothing: its `status.placement.phase` stays `Pending`, and [Routable](#routable) is `False` with reason `NotPlaced`. Raise the cap, or lower the shares — fewer `split.replicas`, or terms that match more clusters — and placement accepts the next plan.

### What the validator refuses

The InferenceService validator refuses a `weights` block or a `maxPerCluster` map that can't work — and one case that needs neither: a divided router without a positive `router.minReplicas`. On the control-plane cluster, where [the control-plane role turns the validator off](../../reference/operate-ome/controller-manager-flags.md#what-the-control-plane-role-turns-off), the same checks run in placement instead: the service's `PlacementInputValid` condition turns `False` with reason `InvalidPlacementIntent` and the same message, and placement accepts no new plan. The first refusal is also a rule on the CRD itself, so the API server enforces it on every cluster, the control-plane cluster included.

| The spec | The refusal |
| --- | --- |
| `weights` on a term in any mode but `Split`, `SplitByCapacity` included — or in `Split` beside a `spec.placement.split` block | `clusterAffinity weights are allowed only in Split and replace spec.placement.split; remove split` |
| A weight for a component the service doesn't declare | `spec.placement.clusterAffinity[0].weights.decoder names a component the service does not declare` |
| A cap in [`split.maxPerCluster`](#a-cap-on-each-clusters-share) for a component the service doesn't declare | `spec.placement.split.maxPerCluster.decoder names a component the service does not declare` |
| A `router` cap outside mode `Split` — a `split` block can't carry weights, and a Split without them [always divides the routers](#each-components-share) | `spec.placement.split.maxPerCluster.router applies only when Split divides the routers` |
| A router without a positive `router.minReplicas`, in a Split [that divides the routers](#each-components-share) — a spec with no `weights` block included | `Split divides router.minReplicas across clusters when no term sets weights, or when a term sets weights.default or weights.router; set a positive router.minReplicas` |
| A `spec.placement.policy` other than `ClusterAffinity` | `spec.placement.policy must be ClusterAffinity; the ComponentAffinity policy was removed, set each component's weight in the weights block of each clusterAffinity term` |

A term carries its weights only in the `weights` block: the deprecated scalar `weight`, which meant `weights.default` and was kept for a rollback to a manager without weights support, is removed. The field is unknown to the InferenceService schema, so a manifest that still sets it no longer applies by default: `kubectl apply` asks the API server for strict validation, which rejects a field the schema doesn't have with an `unknown field` error. A client that doesn't ask for strict validation gets the field dropped instead: the API server prunes the scalar as an unknown field and accepts the InferenceService, with at most a warning. A stored service that carried the scalar loses it silently too. A pruned term weighs as if the line weren't there: with no `weights` on any term, every matched cluster gets an equal share, and a term that set only the scalar counts as 1 beside terms that set `weights`. To keep the shares the scalar set, move each value into both sides of `weights.default`: `weight: 2` becomes `default: {min: 2, max: 2}`, whose `min` side divides the service's `minReplicas` the way the scalar divided the count. The API server itself rejects an empty `weights` block, an integer in place of a ratio object — a type error, since every key under `weights` is an object now — and a `min` or `max` below 1.

### The PlacementComponentShares condition

On a `Split` InferenceService whose terms set `weights`, placement writes the condition `PlacementComponentShares` into the service's `status.conditions` whenever it has something to report: a decoder or a divided router, or a weight that goes unused. It's advisory — it never gates placement — and its status is `True`:

| Reason | What it means |
| --- | --- |
| `FollowEngineShares` | Every divided component follows the engine's shares. |
| `OwnWeights` | At least one component is split by its own weights. |

The message names each component's rule, such as `decoder follows the engine shares` or `router is split by its own weights`, and ends with the weights that do nothing because their cluster got no engines, such as `unused because the cluster holds no engine: router weight on cluster-b`. OME removes the condition from a service whose terms set no weights, and from an engine-only service whose every weight is in use.

For example, the same split for a service with a decoder that follows the engines and one router per cluster:

```yaml
spec:
  decoder:
    minReplicas: 6
    maxReplicas: 6
  router:
    minReplicas: 2
    maxReplicas: 2
  placement:
    policy: ClusterAffinity
    mode: Split
    clusterAffinity:
      - matchFields:
          - key: metadata.name
            operator: In
            values: [cluster-a]
        weights:
          default:
            min: 2
            max: 2
          router:
            min: 1
            max: 1
      - matchFields:
          - key: metadata.name
            operator: In
            values: [cluster-b]
        weights:
          default:
            min: 1
            max: 1
          router:
            min: 1
            max: 1
```

`default` covers the decoder, so it follows the engines: four decoders on `cluster-a`, two on `cluster-b`. The router weights divide `router.minReplicas` evenly, one router on each. The condition reports both rules:

```bash
kubectl get inferenceservice llama-chat -n llama-demo \
  -o jsonpath='{range .status.conditions[?(@.type=="PlacementComponentShares")]}{.reason}: {.message}{"\n"}{end}'
```

```output
OwnWeights: decoder follows the engine shares; router is split by its own weights
```

### A shrinking share holds until its replacements are ready

A plan change can shrink the share of a cluster that stays in the placement: new weights, a lower `split.replicas`, or a new cluster joining the split. The cluster's decoders and divided routers don't drop to the new share at once. Placement keeps the floor on the cluster's copy — the `minReplicas` it wrote there — at the old value until the replacements on the growing clusters are ready, so the shrink never removes ready replicas the fleet still needs: the ready replicas on the clusters serving traffic stay at or above the component's count, the one [Each component's share](#each-components-share) divides. The hold covers only the components that divide their own counts over the engine's clusters — the decoder and a divided router — never the engine's own shares.

A held floor falls in two steps. The cluster's unready replicas leave at once: the floor drops to its ready count right away, though never below the new share. Its ready replicas leave only while the serving clusters' ready replicas stay at or above the component's count; when more than one cluster waits, the first by name releases first. A cluster whose copy OME can't observe keeps the floor it was last given, and placement never holds a cluster it's retiring: one that's draining or runs no replicas follows [the drain-first move below](#a-placement-move-drains-a-cluster-first) instead.

While any floor is held, the InferenceService's `PlacementConverged` condition — `True` with reason `AllocationConverged` once the clusters apply the accepted allocation — is `False` with reason `ReplacementNotReady`, and its message names each held floor. Another problem, such as a failed member write, reports its own reason in its place.

The floors are in the control-plane InferenceService's `status.placement.candidates`. On a service with a decoder or a divided router, each cluster's [`componentFloors`](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-CandidateComponentFloor) lists every component placement scales, with `current`, the floor on the cluster's copy now — zero without a copy — and `desired`, the floor at the accepted plan's shares. A `current` above `desired` is a held floor. An engine-only service lists no floors, and neither does a cluster whose floors are all zero.

Take [the service above](#the-placementcomponentshares-condition) and raise both sides of `cluster-a`'s `default` ratio from 2 to 5. The engine and decoder shares turn 5:1 — `cluster-b`'s decoder floor falls from 2 to 1, `cluster-a`'s rises from 4 to 5 — and the router weights still divide the routers evenly. The six decoders of `decoder.minReplicas` are the fleet's count, so until `cluster-a`'s fifth decoder is ready, `cluster-b` keeps its second one:

```bash
kubectl get inferenceservice llama-chat -n llama-demo \
  -o jsonpath='{range .status.placement.candidates[*]}{.cluster}:{range .componentFloors[*]} {.component}={.current}/{.desired}{end}{"\n"}{end}'
```

```output
cluster-a: engine=5/5 decoder=5/5 router=1/1
cluster-b: engine=1/1 decoder=2/1 router=1/1
```

`cluster-b`'s copy keeps `decoder.minReplicas: 2`, so its second decoder keeps running and serving. The condition names the hold:

```bash
kubectl get inferenceservice llama-chat -n llama-demo \
  -o jsonpath='{range .status.conditions[?(@.type=="PlacementConverged")]}{.status} {.reason}: {.message}{"\n"}{end}'
```

```output
False ReplacementNotReady: cluster-b keeps 2 decoder replicas until their replacements on other clusters are ready
```

Nothing is stuck. Once the fifth decoder serves on `cluster-a`, the floor falls to the share on its own, `cluster-b`'s entry reads `decoder=1/1`, and `PlacementConverged` returns to `True`.

## A placement move drains a cluster first

Placement can zero a weight on its own, with no drain of yours. When a plan change retires one of a `Split` or `All` placement's homes, placement asks that cluster to drain first: in the control-plane InferenceService's `status.placement.candidates`, the cluster's [`allocation.drainRequested`](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-CandidateAllocationStatus) turns `true`, and the map's next table holds its entry at 0. A home that stays with a smaller share isn't drained: [its decoders and divided routers hold until their replacements are ready](#a-shrinking-share-holds-until-its-replacements-are-ready). An `All` or `Single` move starts only when every component's `minReplicas` is positive: [a service scaled to zero holds the move](#a-move-needs-a-positive-floor-on-every-component).

Placement removes the InferenceService's copy from the cluster only after the map shows the zero. Until then the entry looks intact apart from its weight: it keeps its endpoint, `healthy: true` and its positive `capacity.allocated` and `capacity.ready`, and it gets no `drainRefs` — those list only the drains of the `ome.io/traffic-drain` annotation. That's the designed order of a move, not a fault, and there's nothing to undrain: the zero stays until the copy is gone and the entry leaves the table. To tell a draining cluster from a bug, read the allocations:

```bash
kubectl get inferenceservice llama-chat -n llama-demo \
  -o jsonpath='{range .status.placement.candidates[*]}{.cluster}={.allocation.drainRequested}{"\n"}{end}'
```

```output
cluster-a=true
cluster-b=
```

Placement is draining `cluster-a`, and `cluster-b` keeps its traffic. When a plan drains every cluster that has capacity, [Routable](#routable) turns `False` with reason `NoRoutableCapacity`, and the entries keep showing that capacity.

A `Single` move to another cluster also drains the cluster it leaves, but the map never holds its entry at 0: the status update that requests the drain also makes the new cluster the plan's winner, and in `Single` mode a cluster that placement is draining leaves the table. Placement removes the copy only after the entry is gone, so the retiring cluster's replicas outlive its entry; until they're removed, the allocations above show the cluster with `drainRequested: true`.

### A move needs a positive floor on every component

Placement records a floor for every component of a home's copy — the component's `minReplicas` as resolved for that cluster: the service's value, or the runtime's, or the operator default when both leave it unset. The accepted floors are on the cluster's candidate, in [`allocation.currentHome.replicaFloors`](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-PlacementHomePolicy). A component with `minReplicas: 0` gives its home a zero floor, and a home that keeps its place can run one: an idle copy stays placed, and lowering a retained home's `minReplicas` is local scaling — its cluster applies it without a move.

A move is held to a higher bar. In mode `All`, a plan change that retires a home — one an edited `clusterAffinity` term no longer matches — or adds one that starts with replicas, and in mode `Single`, a move to another cluster, need a positive floor on every component, on every current home — the one that retires included — and on the move's target. While any of those floors is 0, placement refuses to start the move: nothing drains — `allocation.drainRequested` stays unset — no copy reaches the destination cluster, the home that would retire keeps its copy and its traffic, and the accepted plan, the map's table and `status.placement.phase` keep their last state. The service's `PlacementConverged` condition turns `False` with reason `PositiveFloorRequired`, every pass, until the floors change:

```bash
kubectl get inferenceservice llama-chat -n llama-demo \
  -o jsonpath='{range .status.conditions[?(@.type=="PlacementConverged")]}{.status} {.reason}: {.message}{"\n"}{end}'
```

```output
False PositiveFloorRequired: placement movement requires positive component floors: placement movement requires a positive engine floor
```

The message names a component whose floor is 0, as above, or reads `Configure positive component minReplicas before moving the retained home`. One case names none: in mode `All`, a floor set back to 0 mid-move gets the bare `placement movement requires positive component floors`.

!!! note
    The floors are what a move can count. A move retires a home only once the replicas the plan keeps elsewhere are accounted for, and a floor of 0 is met by no replicas at all: placement can't tell an idle scale-to-zero copy from a lost one, so a zero floor can't vouch for a replacement, or release the home that runs it.

To let the move run, set a positive `minReplicas` on every component the service declares — engine, decoder and router alike. Placement writes the new floors to the retained home's copy first, then starts the move. A `minReplicas` set back to 0 mid-move holds the move where it is, so keep the floors positive until `PlacementConverged` returns to `True` with reason `AllocationConverged`. Then `minReplicas: 0` is local scaling again, and the home it idles stays placed.

## Why a cluster's weight is zero

Compare the entry with these rows, and take the first that matches:

| What the entry shows | Why the weight is 0 |
| --- | --- |
| `drainRefs` lists an ID | A drain holds the cluster at 0, whatever its capacity. Remove the drain by its ID, as [Drain a workload cluster](../../guides/multi-cluster/drain-a-workload-cluster.md) shows. |
| `capacity.guaranteedReplicas: 0` | In [StaticWeights mode](../../guides/multi-cluster/tune-routing-capacity-polling.md#staticweights-mode) the cluster weighs its guaranteed count, and the engine or the decoder is guaranteed no replicas there, so its live counts can't restore the weight. Give the component a count on the cluster: a `maxReplicas` or `minReplicas` in the spec, or a larger share of the split. |
| No `drainRefs`, `healthy: true`, and `capacity.allocated` and `capacity.ready` above 0 | Placement is draining the cluster: [a placement move removes the cluster's copy only after this zero is in the map](#a-placement-move-drains-a-cluster-first), so the entry keeps its counts until then. The cluster's entry in `status.placement.candidates` shows `allocation.drainRequested: true`, and there's no drain to remove. |
| `capacity.reportedWeight: "0"` | The cluster reports that it can serve nothing. In [Reported mode](../../guides/multi-cluster/tune-routing-capacity-polling.md#reported-mode) the report is the cluster's capacity, so its ready replicas can't restore the weight; a positive report does, while the cluster has a ready replica. |
| No `capacity.ready`, and `healthy: false` | The cluster has no ready replica, the InferenceService's copy there isn't `IngressReady` yet — or the replicas are serving and the control plane can't read the cluster. [The candidate's `observationFailingSince` says which](#a-cluster-the-control-plane-cant-read). |
| No `capacity.allocated`, `capacity.source: Endpoint` and `capacity.reported: 0` | The cluster reports that it can serve nothing, although its replicas are ready. |
| No `capacity.allocated`, and `capacity.source: ControlPlane` | Placement admitted no replicas on the cluster. |
| `probe.gated: true`, and `healthy: false` | The probe gated the cluster after repeated failures. `probe.message` holds the last one. |

If every entry has weight 0, or the table is empty, the [Routable](#routable) condition names the cause for the whole map.

### A cluster the control plane can't read

An entry's counts are the control plane's view: each pass, placement reads the InferenceService's copy on the workload cluster, and `capacity.ready` is the ready count of the last read that succeeded. When the reads fail — the cluster's API server unreachable, its connection down — the replicas there can stay Ready and serving while the entry loses `capacity.ready` and `healthy: true`, and its weight goes to 0: a ready count the control plane can't observe is withdrawn, not trusted. The entry keeps its endpoint and `capacity.allocated`.

Two fields on the cluster's candidate in the InferenceService's [`status.placement.candidates`](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-CandidatePlacement) tell this apart from replicas that really aren't ready:

```bash
kubectl get inferenceservice llama-chat -n llama-demo \
  -o jsonpath='{range .status.placement.candidates[*]}{.cluster} observationKnown={.observationKnown} observationFailingSince={.observationFailingSince}{"\n"}{end}'
```

```output
cluster-a observationKnown=true observationFailingSince=
cluster-b observationKnown= observationFailingSince=2026-11-04T08:57:12Z
```

- `observationKnown: true` means the pass read the cluster, so the candidate's counts are current: a missing `capacity.ready` really is no ready replica, or a copy that isn't `IngressReady` yet.
- `observationFailingSince` is set while the reads fail, and `observationKnown` is left out, which reads as `false`. It records the first failed read, and the candidate's fields are retained evidence from the last successful read — the ready count only through the grace below. Here `cluster-b`'s replicas may well be serving — the control plane just can't see them.

How long a retained ready count lasts is the observation grace: `ome.multicluster.config.placement.observationGrace` in the control-plane cluster's `ome-resources` values, a duration such as `2m`. While it lasts, counted from `observationFailingSince`, the candidate keeps the ready count of the last successful read, so the entry keeps its weight and a blip in the control plane's view doesn't move traffic. Once it passes with the reads still failing, the ready count drops to 0 and the entry takes the shape above: no `capacity.ready`, `healthy: false`, weight 0. The start is stored in status, so a controller restart neither restarts nor ends the grace. A pass that reads the cluster again clears both fields, and the counts are current again.

The chart ships `observationGrace` empty, which is no grace: on a default installation, a cluster's ready count is withdrawn at the first failed read — and a pass reads each cluster once, unless [`memberReadRetry`](../../guides/operate-ome/configure-the-controller.md#retry-a-failed-member-read-within-a-placement-pass) lets it retry a transient failure. A grace keeps traffic flowing through blips the retries can't cover, at the cost of keeping weight that long on a cluster whose real state the control plane can't see. To alert on failing reads, the controller reports both fields [as gauges](../../guides/operate-ome/metrics.md#watch-placement-in-the-controllers-metrics).

## Conditions

`Routable`, `OverrideActive` and `CapacityFallback` describe the table. `Published` says whether the publisher has written it to the gateway, and [`PublicationFallback`](#publicationfallback) whether the publisher serves a retained plan in its place.

### Routable

`Routable` says whether a gateway can send the InferenceService's requests anywhere:

| Status | Reason | What it means |
| --- | --- | --- |
| `True` | `Routable` | At least one entry has a positive weight. |
| `True` | `AllHomesProbeFailed` | The probe gates every cluster, and `allFailedPolicy: PreserveTraffic` keeps the weights that the clusters' capacity gives them. |
| `False` | `NotPlaced` | The InferenceService's `status.placement.phase` isn't `Placed`, so the table is empty. |
| `False` | `NoAddressableHome` | The InferenceService is placed, but no admitted cluster reports an endpoint, so the table is empty. |
| `False` | `TrafficDrain` | Drains hold every cluster that had a positive weight. |
| `False` | `AllHomesUnready` | No cluster has a ready replica, and none has a `capacity.reportedWeight`. |
| `False` | `NoRoutableCapacity` | No cluster that the probe leaves open, and that placement isn't draining, has capacity: `capacity.allocated` and `capacity.ready` both above 0, a positive `capacity.reportedWeight` in place of them — or, in StaticWeights mode, a ready replica and a positive `capacity.guaranteedReplicas`. When [a placement move drains](#a-placement-move-drains-a-cluster-first) every cluster that has capacity, the entries keep those counts. |
| `False` | `AllHomesProbeFailed` | The probe gates every cluster, and its `allFailedPolicy` is `Drain`. |

### OverrideActive

`OverrideActive` says whether drains hold any entry:

| Status | Reason | What it means |
| --- | --- | --- |
| `True` | `OverridesApplied` | At least one drain holds an entry. |
| `False` | `OverridesPending` | The InferenceService has drains, but none names a cluster in the table. `kubectl ome traffic drain` doesn't check the name against the map, so look for a misspelling. |
| `False` | `NoOverrides` | The InferenceService has no drains. |
| `Unknown` | `OverridesInvalid` | The `ome.io/traffic-drain` annotation can't be parsed, usually after a hand edit, and the message holds the parse error. The map keeps its last valid table, so the drains of the last valid value still hold their clusters at 0. See [The TrafficMap stops changing after a hand edit](../../guides/multi-cluster/drain-a-workload-cluster.md#the-trafficmap-stops-changing-after-a-hand-edit). |

While the reason is `OverridesInvalid`, only this condition changes: the entries, `Routable` and `CapacityFallback` keep describing the last valid table, and the condition's `observedGeneration` is that table's generation.

### CapacityFallback

`CapacityFallback` is `True` when capacity polling is on and an entry has no current report:

| Status | Reason | What it means |
| --- | --- | --- |
| `True` | `EndpointCapacityUnavailable` | At least one entry has no current report, and its `capacity.fallbackReason` says why. The entry uses the control plane's count — in [Reported mode](../../guides/multi-cluster/tune-routing-capacity-polling.md#reported-mode), only once its cached reports expire too. |
| `False` | `EndpointCapacityAvailable` | Every entry has a current capacity report. |
| `False` | `CapacityPollingDisabled` | Capacity polling is off — [StaticWeights mode](../../guides/multi-cluster/tune-routing-capacity-polling.md#staticweights-mode) included, which polls nothing. |
| `False` | `NoCapacityTargets` | The table is empty, so there's nothing to poll. |

### Published

The built-in publisher writes the table into an HTTPRoute, by default `llama-chat-global` in the InferenceService's namespace, and `status.gatewayRef` names it. The route has a backend for each entry, at the entry's weight, entries at weight 0 included. [How publishing works](../../guides/multi-cluster/publish-a-global-endpoint.md#how-publishing-works) lists what else it writes.

`Published` means that the publisher wrote the route. The HTTPRoute's own status says whether the gateway accepted it, as [Check the publication](../../guides/multi-cluster/publish-a-global-endpoint.md#step-2-check-the-publication) shows.

| Status | Reason | What it means |
| --- | --- | --- |
| `True` | `Published` | The publisher wrote the current table. |
| `False` | `Transitioning` | The publisher is writing the current table — or the retained plan, when [fallback](#publicationfallback) engages. |
| `False` | `PublicationFallback` | A fallback-capable publisher applied its retained last positive plan in place of the current table, which gives no cluster a positive weight: the gateway serves the retained plan, and [`PublicationFallback`](#publicationfallback) is `True` with reason `LastPositiveRetained`. The built-in publisher never sets it. |
| `False` | `EligibilityUnknown` | A fallback-capable publisher asks to retain its plan, but a lagging status can't tell a lost placement from one still being written: the route doesn't change, and the publisher retries. [`PublicationFallback`](#publicationfallback) is `Unknown` with the same reason. |
| `False` | `Withdrawn` | One of `globalGateway`, `backendPort` or the InferenceService's global hostname is missing, so the publisher deleted its route. See [Withdrawn](../../guides/multi-cluster/publish-a-global-endpoint.md#published-is-false-with-reason-withdrawn). |
| `False` | `InvalidPlan` | The table can't become a route, for example because it has more than 16 entries. See [InvalidPlan](../../guides/multi-cluster/publish-a-global-endpoint.md#published-is-false-with-reason-invalidplan). |
| `False` | `InvalidOptions` | `spec.routing.publisher.options` sets options, and the built-in publisher takes none. |
| `False` | `ClaimRejected` | The publisher can't claim the route or one of its objects, for example because another route already publishes the global hostname. See [ClaimRejected](../../guides/multi-cluster/publish-a-global-endpoint.md#published-is-false-with-reason-claimrejected). |
| `False` | `ApplyFailed` | Writing or deleting the route, or one of its objects, failed. See [ApplyFailed](../../guides/multi-cluster/publish-a-global-endpoint.md#published-is-false-with-reason-applyfailed). |
| `False` | `DrainFailed` | After the route moved, for example because `routeNamespace` changed, setting the old route's weights to 0 failed. |
| `False` | `InvalidOwner` | The publisher can't vouch for the map's InferenceService: reading it failed, the map's `spec.observedISVCGeneration` is ahead of the service's `metadata.generation` — a generation the service never had — or the map's name, `spec.service`, controller reference or `status.sourceUID` doesn't match it, as with a map left from an earlier InferenceService with the same name. A map behind its service, as after every spec change, doesn't get this reason: the publisher waits for the rewrite, and the condition stands. See [When the map stops updating](#where-it-comes-from). |
| `False` | `LegacyLifecycleActive` | The publisher waits for the legacy endpoint publisher to finish its cleanup. See [LegacyLifecycleActive](../../guides/multi-cluster/publish-a-global-endpoint.md#published-is-false-with-reason-legacylifecycleactive). |
| `False` | `PublisherChanged` | `status.publisher` lists targets that another publisher claimed, for example after `ome.multicluster.config.routing.publisher.name` changed. |
| `False` | `Finalizing` | The map is being deleted, and the publisher is removing its route. |
| `False` | `Unpublished` | The InferenceService stopped being routed or is being deleted. If the map is being deleted, the publisher has removed its route. |
| `False` | `UnpublishFailed` | OME doesn't set this reason. When removing the route fails, `Published` stays `Finalizing`, and the manager logs `TrafficMap publisher finalization failed` and retries. |

When publishing fails, the route from the last success stays, and `status.gatewayRef` still names it. The condition's message is generic. The error is in the manager's log, on a line that reads `TrafficMap publisher reconciliation failed`. The publisher retries on its own.

### PublicationFallback

`kubectl describe` also shows `PublicationFallback` — [the columns above](#read-a-trafficmap) leave it out. It's abnormal-true: `True` means the publisher has applied a retained positive plan instead of the current table. Retaining plans is a capability a publisher opts into, and the built-in publisher doesn't retain them, so with it the condition is `False` with reason `Unsupported` after every successful publish. An external fallback-capable publisher — `ome.multicluster.config.routing.publisher.name` selects one — keeps the last positive plan it fully applied, and, when its plan asks to, serves it in place of a current table that gives no cluster a positive weight.

The publisher replays the retained plan only against a definitive loss, read from fresh status: [`Routable`](#routable) is `False` with reason `NotPlaced` on a `Single` service that lost its cluster, `NoAddressableHome` while ready replicas have no address, or `AllHomesUnready` when the publisher's plan opts into replaying through that verdict — unready homes can be a real outage, so no plan replays through it by default. It never replays for `TrafficDrain`, `NoRoutableCapacity` or `AllHomesProbeFailed`, never while the InferenceService has drains — even drains that hold nothing — and never over a `Reported`-mode table [in which an entry carries a current report](#read-a-trafficmap). The retained plan must also still fit: captured for this InferenceService spec, compatible with the current plan by the publisher's own digest, and its targets matching the recorded claims. Under the all-homes-unready opt-in, a plan from an earlier spec and a current claim set that's a subset, with every omitted retained target at weight 0, fit too.

| Status | Reason | What it means |
| --- | --- | --- |
| `True` | `LastPositiveRetained` | The publisher applied its retained plan in place of the current table. `Published` is `False` with reason `PublicationFallback`. |
| `False` | `Unsupported` | The publisher doesn't retain plans. With the built-in publisher, this follows every successful publish. |
| `False` | `CurrentPlanApplied` | A fallback-capable publisher applied the current table, which gives a cluster a positive weight, and retained it as the new last positive plan. |
| `False` | `ApplyCurrent` | A fallback-capable publisher applied a current table with no positive weight — its plan chose to, or the fallback didn't engage — and dropped the retained plan. |
| `False` | `Withdrawn`, `Unpublished` or `Finalizing` | The publication is withdrawn, unpublished or finalizing. `Published` has one of the same reasons, not always the matching one. |
| `Unknown` | `Transitioning` | The publisher is writing the current table, or the retained plan. |
| `Unknown` | `EligibilityUnknown` | The publisher asks to retain, but a status that lags — the InferenceService's behind its spec, or the map's conditions behind its generation — can't tell a lost placement from one still being written. `Published` is `False` with the same reason, and the publisher retries. |
| `Unknown` | A `Published` failure reason | A publish is failing or rejected, and the condition carries the same reason as [`Published`](#published), such as `ApplyFailed`. |

While the condition is `True`, the gateway serves the retained plan — the targets and weights in [`status.publisher.lastPositive`](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-TrafficMapPublisherLastPositive) — and not the current table. The route isn't stale by accident: `status.published` is `false`, and `status.observedTrafficMapGeneration` holds the generation the retained plan was applied at, so [the staleness checks](#staleness-checks) keep showing the publisher behind the map while the state stands. The [`ome_trafficmap_publication_fallback` gauge](../../guides/operate-ome/metrics.md#watch-the-trafficmap-in-the-controllers-metrics) reads `1` exactly while it does. The state ends when the publisher applies a current plan again — the table gets a positive weight back, or the fallback stops applying and the current table publishes as it is — or when the publication is withdrawn or unpublished.

## Staleness checks

Before you rely on a map, check that it's current:

| Compare | With | A mismatch means |
| --- | --- | --- |
| `spec.observedISVCGeneration` | The InferenceService's `metadata.generation` | OME hasn't built a table from the latest spec yet. If the mismatch stays, see [When the map stops updating](#where-it-comes-from). |
| `status.observedTrafficMapGeneration` | The map's `metadata.generation` | The publisher hasn't published the latest table. After a failure, it still holds the generation of the last success. |
| Each condition's `observedGeneration` | The map's `metadata.generation` | The condition describes an older table. |
| `status.sourceUID` | The InferenceService's `metadata.uid` | The map is left from an earlier InferenceService with the same name. |
| Each candidate's `observationKnown` in the InferenceService's `status.placement.candidates` | `true` | The control plane can't read that cluster: its entry's counts are retained from the last successful read, and [the observation grace](#a-cluster-the-control-plane-cant-read) bounds how long they keep the weight. |
| `probe.lastProbeTime` | The current time | A time much older than the probe's `period` means that the prober has stopped. |

To compare the map's generation with the one that the publisher last published:

```bash
kubectl get trafficmap llama-chat -n llama-demo \
  -o jsonpath='{.metadata.generation} {.status.observedTrafficMapGeneration}{"\n"}'
```

```output
4 4
```

The numbers match, so the publisher has published the latest table.

## When the map stops updating {#where-it-comes-from}

Some errors stop OME from updating a map. The map keeps its last table and conditions, and the route keeps its last published weights. `Published` doesn't report the stop. A map behind its InferenceService's new `metadata.generation` isn't invalid to the publisher: each pass ends without a status write — a published map keeps `Published` `True` — and logs `TrafficMap waits for the rewrite that follows its owner's newer generation`. [`InvalidOwner`](#published) means the map isn't the service's, not that it's behind. What shows the stop is [the first staleness check](#staleness-checks): `spec.observedISVCGeneration` stays below the service's `metadata.generation`. A malformed drain annotation is the one error the map itself reports, as [`OverrideActive`](#overrideactive) `Unknown` with reason `OverridesInvalid`; the others show only in the manager's log. Read every replica's log with `kubectl logs -n ome -l control-plane=ome-controller-manager --tail=-1`.

| Log error | Cause |
| --- | --- |
| `validate placement intent:` | The InferenceService carries the obsolete `ome.io/accelerator-requirements` or `ome.io/cluster-selector` annotation. Remove the annotation, and put the restriction in `spec.placement.clusterAffinity`. |
| `validate routing policy:` | A factor in `spec.routing.capacityFactors` is 0 or negative. See [The weights don't change](../../guides/multi-cluster/weight-traffic-for-heterogeneous-clusters.md#the-weights-dont-change). |
| `parse ome.io/traffic-drain:` | The drain annotation is malformed. The map's `OverrideActive` condition carries the same error — unless the service had no map when the value went bad, which leaves the error only in the log: OME creates no map until the value parses. See [The TrafficMap stops changing after a hand edit](../../guides/multi-cluster/drain-a-workload-cluster.md#the-trafficmap-stops-changing-after-a-hand-edit). |
| `TrafficMap llama-demo/llama-chat exists but is not controlled by InferenceService UID` | A TrafficMap with that name belongs to something else, for example an earlier InferenceService with the same name. |

## Next steps

- [Publish a global endpoint](../../guides/multi-cluster/publish-a-global-endpoint.md): write the map's weights into your global gateway.
- [Weight traffic for heterogeneous clusters](../../guides/multi-cluster/weight-traffic-for-heterogeneous-clusters.md): count one cluster's replicas for more with a capacity factor.
- [Tune routing capacity polling](../../guides/multi-cluster/tune-routing-capacity-polling.md): cap a cluster's weight at the capacity it reports, make the report the weight, or pin the weight at the replicas the cluster is guaranteed.
- [Configure routing health probes](../../guides/multi-cluster/routing-health-probes.md): gate a cluster's weight on an end-to-end probe.
- [Drain a workload cluster](../../guides/multi-cluster/drain-a-workload-cluster.md): hold a cluster at weight 0 with kubectl ome traffic drain.
