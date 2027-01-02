---
title: Project quota across clusters
description: "Author one fleet-wide AcceleratorQuota tree on the control-plane cluster, and let the alpha management-mode quota manager project each workload cluster's share onto it, with Proportional or Explicit splits."
since: v1.3
---

One [AcceleratorQuota](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-AcceleratorQuota) tree can budget a whole fleet. The quota manager's `management` mode holds that tree on the control-plane cluster, splits every budget into per-cluster shares, and writes each share onto its workload cluster as a projected copy, which the cluster's own `workload`-mode quota manager turns into [Kueue](https://kueue.sigs.k8s.io/) queues, as in [Set accelerator quotas](accelerator-quota.md). Fleet quota is alpha: its API and settings can change between releases, and the projection stays off until the chart sets `projection.origin` and `projection.fieldManager`, as [Step 2](#step-2-install-the-management-plane-quota-manager) shows.

You give 36 A100 GPUs to the group `ml-research`, fleet-wide: 24 for `team-alpha`, split across the clusters in proportion to their capacity, and 12 for `team-beta`, split exactly as you author it, with a borrowing-only queue on the smaller cluster.

<div class="prerequisites" markdown>

- A control-plane cluster, here the kubeconfig context `hub`, with the workload clusters `cluster-a` and `cluster-b` registered and Ready, as in [Set up multi-cluster serving](../multi-cluster/set-up-multi-cluster.md). The quota manager connects through the same [WorkloadClusters](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-WorkloadCluster) and kubeconfig Secrets, as the ServiceAccount `ome-control-plane` that the guide creates.
- On each workload cluster, the `workload`-mode quota manager, Kueue and the ResourceFlavor `a100` from [Set accelerator quotas](accelerator-quota.md), with the namespace `ml-serving` enrolled. Here `cluster-a` has 32 A100 GPUs and `cluster-b` has 16.
- No locally authored tree on the workload clusters: a fleet node and a local node must not share a name, so delete that page's `ml-research` tree there first, as its [Clean up](accelerator-quota.md#clean-up) shows.
- The `ome-quota-manager` image from [Step 1 of Set accelerator quotas](accelerator-quota.md#step-1-install-the-quota-manager), here `registry.example.com/ome/ome-quota-manager:dev`: the control-plane cluster runs the same image.
- Helm 3 or 4, and the rights to create cluster-scoped objects on every cluster.

</div>

## How projection works

On the control-plane cluster — the hub — the tree is authored, and every budget's `nominal` is the fleet-wide total. On each pass, the management plane:

1. Reads each member's capacity from that member's own `root`, which its workload-mode quota manager measures. The hub measures nothing itself: it holds no credential to read a member's nodes.
2. Resolves every leaf's budgets into per-cluster allowances, under the split policies in [How a budget splits](#how-a-budget-splits).
3. Applies each member's copies with a server-side apply, parents first, and restores their fields if anything else changes them.
4. Reads each copy's status back, onto the source node's `status.clusters` and `status.budgets`.
5. Sweeps the copies that no longer belong — a deleted share, a cluster a leaf left — matching the origin label below, so it can only ever remove what this plane wrote.

A projected copy is an AcceleratorQuota with the source's name on the member. It carries the label `ome.io/quota-origin`, set to the plane's `projection.origin`, and annotations with the source's generation and UID and the cluster it was computed for. Its budget holds the resolved share, never the fleet total: the split policy and `perCluster` are dropped, a `lendingLimit` above the share is lowered to it, and `spec.preemption` and `spec.priorityTier` travel verbatim. A leaf's ancestors are projected too, as budget-less topology so its `parentRef` resolves, and `root` is never projected — each member's own controller creates its `root` and reports capacity on it. The member renders the copies into Kueue exactly as it renders an authored tree, with its own `enrolledNamespaces`, and borrowing, [reclamation](accelerator-quota.md#reclaim-borrowed-gpus) and usage stay per cluster: each member has its own Kueue cohort.

!!! warning "A fleet node's name is taken over on every member"
    The hub applies its copies with forced ownership. A node an admin authored on a member under a fleet node's name is stamped with the origin marks and rewritten on the hub's next pass, and the sweep treats it as a copy from then on. Author a tenant either on the hub or on one member, never both.

## Step 1: Let the hub write quota on the workload clusters

The `ome-quota-manager` chart on each workload cluster defines what a management plane may do there, in a ClusterRole that `quotaManager.remoteAccess` installs: read, create, update and delete AcceleratorQuotas, and nothing else — not their status, which the member's own quota manager writes, and nothing of Kueue's. Like the [placement access](../multi-cluster/set-up-multi-cluster.md#step-2-give-the-control-plane-access), it creates no identity: `subjects` binds ones you already have, here the ServiceAccount from Set up multi-cluster serving. Add it to each member's values from Set accelerator quotas, keeping the rest of the file:

```yaml title="quota-values.yaml"
global:
  hub: registry.example.com/ome
quotaManager:
  mode: workload
  image:
    tag: dev
  materialize:
    enrolledNamespaces:
      - ml-serving
  remoteAccess:
    enabled: true
    subjects:
      - kind: ServiceAccount
        name: ome-control-plane
        namespace: ome
```

Upgrade both members' releases:

```bash
helm upgrade ome-quota-manager ./charts/ome-quota-manager \
  --kube-context cluster-a --namespace ome -f quota-values.yaml
helm upgrade ome-quota-manager ./charts/ome-quota-manager \
  --kube-context cluster-b --namespace ome -f quota-values.yaml
```

Helm reports both upgrades. The chart adds the ClusterRole `ome-quota-access` and its binding, and changes nothing else, so the pods don't restart. Check the grant on `cluster-a`:

```bash
kubectl auth can-i create acceleratorquotas.ome.io \
  --as=system:serviceaccount:ome:ome-control-plane --context cluster-a
```

```output
yes
```

Run it again with `--context cluster-b`.

## Step 2: Install the management-plane quota manager

The hub runs its own `ome-quota-manager` release, in `management` mode. Two values turn the projection on, and neither has a default: without them the quota manager starts, holds the tree, and projects nothing.

| Value | What it does |
| --- | --- |
| `projection.origin` | The identity stamped on every copy this plane writes, and what its sweep selects on. Two planes projecting onto one member must not share it, or each reaps the other's work. |
| `projection.fieldManager` | Owns the fields this plane applies on a member. Separate from `materialize.fieldManager`, which owns Kueue objects on a workload cluster. |
| `projection.defaultDistributionPolicy` | The fleet-wide fallback split for a budget whose node declares none: `Explicit` or `Proportional`. Empty is not a policy — such a budget is reported unresolved rather than split by a guess. |
| `projection.execCredentials` | Permits kubeconfigs that authenticate through an exec plugin: `enabled`, plus the commands in `allowedCommands`, each matched exactly — a bare name such as `aws` permits PATH resolution, and an absolute path pins one binary. The plugin binary must be in the quota manager's image. |

The `materialize` and `capacity` values are workload-mode settings, which a management install ignores. Write the hub's values:

```yaml title="hub-quota-values.yaml"
global:
  hub: registry.example.com/ome
quotaManager:
  mode: management
  image:
    tag: dev
  projection:
    origin: hub
    fieldManager: hub-projector
    defaultDistributionPolicy: Proportional
```

Install the chart on the hub:

=== "Helm 4"

    ```bash
    helm install ome-quota-manager ./charts/ome-quota-manager \
      --kube-context hub --namespace ome -f hub-quota-values.yaml --server-side=false
    ```

    `--server-side=false` keeps later upgrades from failing with a conflict over the webhook's CA bundle, as in [Install OME](../../getting-started/install.md#step-3-install-ome).

=== "Helm 3"

    ```bash
    helm install ome-quota-manager ./charts/ome-quota-manager \
      --kube-context hub --namespace ome -f hub-quota-values.yaml
    ```

In management mode, the chart also grants the quota manager read access to the WorkloadClusters and, cluster-wide, to the Secrets behind their kubeconfigs. It connects to each WorkloadCluster whose `Ready` condition is `True`, and disconnects one that stops being: it follows the registry that [`kubectl ome cluster status`](../../reference/kubectl-ome/cluster.md) shows and never writes it. Wait for the pods:

```bash
kubectl rollout status deployment/ome-quota-manager -n ome --context hub
```

```output
deployment "ome-quota-manager" successfully rolled out
```

Then check that the projection is on:

```bash
kubectl logs deployment/ome-quota-manager -n ome --context hub | grep -o "Projecting the quota tree onto workload clusters"
```

```output
Projecting the quota tree onto workload clusters
```

If it prints nothing, search the log for `Projection is off`: see [Troubleshooting](#nothing-lands-on-any-cluster).

## Step 3: Author the fleet tree

On a management plane, you create `root` yourself. A workload-mode install creates its own, to report capacity on, but the hub measures nothing, so nothing creates one for you — and without it the tree never assembles:

```yaml title="fleet-root.yaml"
apiVersion: ome.io/v1beta1
kind: AcceleratorQuota
metadata:
  name: root
spec:
  role: Cohort
```

```bash
kubectl apply -f fleet-root.yaml --context hub
```

```output
acceleratorquota.ome.io/root created
```

Then author the tree. The roles, parents and budgets work as in [How quotas work](accelerator-quota.md#how-quotas-work), and the hub runs the same webhook, so a parent still comes before its children. `team-alpha` declares no split policy, so the install's `defaultDistributionPolicy`, `Proportional`, divides its 24 GPUs by each cluster's reported capacity. `team-beta` sets `policy: Explicit` on the budget and authors the shares itself:

```yaml title="fleet-tree.yaml"
apiVersion: ome.io/v1beta1
kind: AcceleratorQuota
metadata:
  name: ml-research
spec:
  role: Cohort
  parentRef:
    name: root
  budgets:
    - resourceName: nvidia.com/gpu
      resourceFlavor: a100
      nominal: "36"
---
apiVersion: ome.io/v1beta1
kind: AcceleratorQuota
metadata:
  name: team-alpha
spec:
  role: ClusterQueue
  parentRef:
    name: ml-research
  budgets:
    - resourceName: nvidia.com/gpu
      resourceFlavor: a100
      nominal: "24"
---
apiVersion: ome.io/v1beta1
kind: AcceleratorQuota
metadata:
  name: team-beta
spec:
  role: ClusterQueue
  parentRef:
    name: ml-research
  budgets:
    - resourceName: nvidia.com/gpu
      resourceFlavor: a100
      nominal: "12"
      policy: Explicit
      perCluster:
        - cluster: cluster-a
          nominal: "12"
        - cluster: cluster-b
          nominal: "0"
          borrowingLimit: "4"
```

```bash
kubectl apply -f fleet-tree.yaml --context hub
```

```output
acceleratorquota.ome.io/ml-research created
acceleratorquota.ome.io/team-alpha created
acceleratorquota.ome.io/team-beta created
```

The hub holds the fleet numbers:

```bash
kubectl get aq --context hub -o custom-columns=NAME:.metadata.name,ROLE:.spec.role,PARENT:.spec.parentRef.name,NOMINAL:'.spec.budgets[0].nominal'
```

```output
NAME          ROLE           PARENT        NOMINAL
ml-research   Cohort         root          36
root          Cohort         <none>        <none>
team-alpha    ClusterQueue   ml-research   24
team-beta     ClusterQueue   ml-research   12
```

Each member holds its share. With 32 of the 48 reported GPUs, `cluster-a` gets 16 of `team-alpha`'s 24, and `team-beta`'s authored 12; `ml-research` arrives as topology, without its fleet budget, and `root` is the member's own:

```bash
kubectl get aq --context cluster-a -o custom-columns=NAME:.metadata.name,ROLE:.spec.role,PARENT:.spec.parentRef.name,NOMINAL:'.spec.budgets[0].nominal'
```

```output
NAME          ROLE           PARENT        NOMINAL
ml-research   Cohort         root          <none>
root          Cohort         <none>        <none>
team-alpha    ClusterQueue   ml-research   16
team-beta     ClusterQueue   ml-research   12
```

On `cluster-b`, `team-alpha` shows 8 and `team-beta` 0. A copy says where it came from:

```bash
kubectl get aq team-alpha --context cluster-a -o jsonpath='{.metadata.labels.ome\.io/quota-origin}{"\n"}'
```

```output
hub
```

From here, each member's workload-mode quota manager writes the teams' ClusterQueues and LocalQueues exactly as in [Step 2 of Set accelerator quotas](accelerator-quota.md#step-2-create-the-quota-tree), and workloads charge a team through the same queue label.

## Step 4: Read the fleet's state on the hub

A leaf's `status.budgets` on the hub pairs the fleet total with each cluster's share and what runs against it, read back from the copies — the hub runs no Kueue, so its figures are the members' added up:

```bash
kubectl get aq team-alpha --context hub -o jsonpath='{range .status.budgets[*]}{.resourceName}{" "}{.resourceFlavor}{" nominal="}{.nominal}{range .perCluster[*]}{" "}{.cluster}{"="}{.nominal}{end}{"\n"}{end}'
```

```output
nvidia.com/gpu a100 nominal=24 cluster-a=16 cluster-b=8
```

Each `perCluster` entry also reports that cluster's `admitted`, `reserved` and `borrowed`, with the same meanings as [Read usage up the tree](accelerator-quota.md#read-usage-up-the-tree) — borrowing is cluster-local, so the fleet's `borrowed` is the clusters' sum. `status.clusters` reports how far each member is:

```bash
kubectl get aq team-beta --context hub -o jsonpath='{range .status.clusters[*]}{.cluster}{" applied="}{.appliedGeneration}{" materialized="}{.materializedGeneration}{" message="}{.message}{"\n"}{end}'
```

```output
cluster-a applied=1 materialized=1 message=
cluster-b applied=1 materialized=1 message=
```

Both generations count the source node's `metadata.generation`, so the three are comparable. `appliedGeneration` is the revision the hub last wrote onto the cluster, and `materializedGeneration` is the revision the member reports it has rendered into Kueue, echoed back from the copy's `status.sourceGeneration`. All three equal means the cluster is caught up; `message` says why one is behind, such as a refused write or a held split, and is empty while nothing is wrong. A member the hub can't read keeps the generations it last earned — unknown and zero are different answers.

The hub's `root` sums the members' capacity, per resource and flavor, next to each member's own reading:

```bash
kubectl get aq root --context hub -o jsonpath='{range .status.capacity[*]}{.resourceName}{" "}{.resourceFlavor}{" "}{.allocatable}{range .perCluster[*]}{" "}{.cluster}{"="}{.allocatable}{end}{"\n"}{end}'
```

```output
google.com/tpu a100 0 cluster-a=0 cluster-b=0
nvidia.com/gpu a100 48 cluster-a=32 cluster-b=16
```

These numbers are what a `Proportional` split divides by. [`kubectl ome quota status`](../../reference/kubectl-ome/quota.md#status) prints the same status, projections included, and the [metrics](accelerator-quota.md#metrics) publish the budget gauges with `plane="management"`, where `nominal` is the fleet total — never sum them with a workload plane's.

## How a budget splits

Each budget resolves its policy from the nearest of three places: the budget's own `policy`, then its node's `spec.distribution.policy`, then the install's `defaultDistributionPolicy`. With none set, the leaf is unresolved — reported, held, and never split by a guess.

### Proportional

`Proportional` divides `nominal` across the clusters in proportion to each one's schedulable capacity of the budget's flavor — accelerators on Ready, uncordoned nodes, as each member last reported on its own `root`. The shares always sum to `nominal` exactly, in whole units of the unit the budget is written in; when the division isn't exact, the spare units go to the largest remainders, and the same inputs always produce the same split. A cluster that reports none of the flavor gets no share and no copy. A cluster where the flavor is installed but nothing is schedulable — every node cordoned or not Ready — keeps its copy at a zero share, so its queues and the work they hold survive the outage.

A proportional split divides by the whole fleet, never by whoever answered. While any registered cluster hasn't reported capacity, every proportional budget holds at its last projected value, because splitting without the absent member would hand its share to the others and over-grant the fleet. And while no cluster reports the budget's flavor at all, there is nothing to divide by, so the split waits. Both show up as [unresolved messages](#a-budget-stays-unresolved).

### Explicit

`Explicit` takes your `perCluster` shares verbatim — once they sum to `nominal` exactly, which the hub re-checks on every pass rather than trusting admission. The webhook doesn't check a split, so shares that don't add up are admitted and surface as an unresolved leaf. Each entry is an [AcceleratorClusterShare](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-AcceleratorClusterShare):

| Field | Meaning |
| --- | --- |
| `cluster` | The WorkloadCluster's name. A cluster can appear once. |
| `nominal` | That cluster's share, the `nominal` of the copy projected there. |
| `borrowingLimit` | Replaces the budget's `borrowingLimit` on this cluster only. Unset, the cluster takes the budget's limit. |

A positive per-cluster `borrowingLimit` also keeps the leaf's copy on a cluster whose share is zero, so the team can run there on borrowed quota alone — `team-beta`'s queue on `cluster-b` admits up to 4 GPUs that `team-alpha`'s 8 leave idle, and [reclamation](accelerator-quota.md#reclaim-borrowed-gpus) can take them back. The budget-level `borrowingLimit` never adds a zero-share cluster, and removing the per-cluster limit, or setting it to zero, removes the queue, unless another budget of the leaf keeps the copy there: a leaf's budgets travel together, so a cluster that keeps the copy for any budget gets them all. A `lendingLimit` is projected clamped to each cluster's share, since Kueue rejects a queue that lends more than it has.

## When the hub holds a projection

The hub prefers a stale share to a wrong one. Whenever it can't recompute a number safely, it leaves the members' existing copies exactly as they are and says why on `status.clusters`:

- **A registered cluster is unreachable.** Every projection holds, and every node's `message` reads `projections held: [cluster-b] unreachable, and re-splitting without them would over-grant the fleet`. Fix the cluster, or deregister it by deleting its WorkloadCluster, and the next pass re-splits.
- **A leaf's split can't be computed.** The leaf's copies hold at their last value and its `message` says what's missing: see [the table below](#a-budget-stays-unresolved). The other leaves are still projected.
- **A node breaks a tree rule.** A node that is [frozen](accelerator-quota.md#conditions) on the hub, by `ContainmentViolated` or any other violation, keeps its copies as they were, with `projection held at its last value:` and the violation's message.

The sweep never removes a held node's copies. Only deleting the node on the hub takes its quota away on purpose: a finalizer then reaps its copies from every member before the node goes.

## Troubleshooting

### Nothing lands on any cluster

If the hub's log prints `Projection is off: set --projection-origin and --projection-field-manager to enable it`, set the two `projection` values from [Step 2](#step-2-install-the-management-plane-quota-manager) and upgrade the release. Otherwise check that the WorkloadClusters are `Ready` with [`kubectl ome cluster status`](../../reference/kubectl-ome/cluster.md): the quota manager only connects to Ready clusters, and while none is connected it projects nothing, which isn't an error. A cluster that is connected but refuses the writes puts the API error in that cluster's `status.clusters` `message` — `forbidden` there means [Step 1](#step-1-let-the-hub-write-quota-on-the-workload-clusters)'s grant is missing or bound to the wrong identity.

### A budget stays unresolved

The `message` on the node's `status.clusters` entries names the budget and what's missing:

| Message | Fix |
| --- | --- |
| `budget nvidia.com/gpu/a100 has no distribution policy, and none is configured fleet-wide` | Set `policy` on the budget, `spec.distribution.policy` on the node, or the install's `defaultDistributionPolicy`. |
| `budget nvidia.com/gpu/a100 is Explicit but names no per-cluster shares` | Add `perCluster` entries. |
| `budget nvidia.com/gpu/a100 is 12 but its per-cluster shares sum to 14` | Make the shares sum to `nominal` exactly. |
| `budget nvidia.com/gpu/a100 names cluster cluster-a twice` | Remove the duplicate entry. |
| `holding nvidia.com/gpu/a100: [cluster-b] has not reported capacity, and splitting without it would over-grant the fleet` | The cluster is connected, but its `root` can't be read, or doesn't exist yet — its workload-mode quota manager isn't running, or is still starting. |
| `no cluster has reported capacity for nvidia.com/gpu/a100 yet, so a proportional split has nothing to divide by` | No member reports the pair. Create the ResourceFlavor on the members, and check their capacity as in [Set accelerator quotas](accelerator-quota.md#step-2-create-the-quota-tree). |

### A cluster stays behind the source

`materializedGeneration` below `appliedGeneration` with an empty `message` means the member received the copy and hasn't rendered it into Kueue. Check the copy's conditions on that member, as in [A node isn't Ready or Materialized](accelerator-quota.md#conditions) — a missing flavor or a frozen node there holds the rendering, not the projection.

### Deleting a fleet node hangs

A deleted node stays terminating until its copies are confirmed gone from every member: with a cluster unreachable, the hub's log repeats `cannot confirm team-beta is gone from [cluster-b]: unreachable, and releasing the node would leave a live budget there`. Reconnect the cluster, or deregister it by deleting its WorkloadCluster, and the deletion finishes.

## Clean up

Delete the fleet tree on the hub, children before parents — the webhook denies deleting a node that still has children — and each node's copies are reaped from every member as it goes:

```bash
kubectl delete aq team-alpha team-beta --context hub
kubectl delete aq ml-research --context hub
kubectl delete aq root --context hub
```

```output
acceleratorquota.ome.io "team-alpha" deleted
acceleratorquota.ome.io "team-beta" deleted
acceleratorquota.ome.io "ml-research" deleted
acceleratorquota.ome.io "root" deleted
```

The members' own `root` nodes stay: they are each member's capacity report, not copies. Then uninstall the hub's release:

```bash
helm uninstall ome-quota-manager -n ome --kube-context hub
```

Helm reports that it kept the Secret `ome-quota-manager-webhook-cert`, which you delete as in [Set accelerator quotas' Clean up](accelerator-quota.md#clean-up). The workload clusters keep their installs; to withdraw the hub's access, set `remoteAccess.enabled: false` in their values and upgrade, reversing [Step 1](#step-1-let-the-hub-write-quota-on-the-workload-clusters).

## Next steps

- [Set accelerator quotas](accelerator-quota.md): the workload half — how each cluster renders its tree into Kueue, charges workloads, reclaims borrowed GPUs and reports capacity.
- [kubectl ome quota](../../reference/kubectl-ome/quota.md): the tree, its status and its problems, projections included, from the command line.
- [Multi-cluster overview](../multi-cluster/overview.md): how placement puts the workloads on the clusters whose quota this page budgets.
