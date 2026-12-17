---
title: Set up multi-cluster serving
description: Run OME's alpha control-plane role on one cluster, register each workload cluster there with a WorkloadCluster and a kubeconfig Secret, and check that OME reports it Ready.
status: preview
since: v1.3
---

Set up multi-cluster serving to run [InferenceServices](../../concepts/serving/inference-services.md) on several clusters from one place. You turn one cluster into the control plane, give it access to each workload cluster, and register each workload cluster there as a [WorkloadCluster](../../reference/api/ome.v1beta1.md#ome-io-v1beta1-WorkloadCluster). OME then reports whether it can reach each one, and placement can use the ones it reaches. The examples make the cluster with the kubeconfig context `hub` the control plane, and register two workload clusters, `cluster-a` and `cluster-b`, whose contexts have the same names.

Multi-cluster serving is alpha, still in development, and off by default. Its API and settings can change without notice. [Multi-cluster overview](overview.md) explains how the parts fit together.

<div class="prerequisites" markdown>

- Three clusters, each running OME v1.3 or later, installed with the `ome-crd` and `ome-resources` charts as the release `ome` in the namespace `ome`, as in [Install OME](../../getting-started/install.md). v1.2.2 has no multi-cluster serving: until v1.3 ships, [install from source](../../getting-started/install.md#install-from-source).
- Helm, and `kubectl` with a context for each cluster and the rights of `cluster-admin` there. The steps create ServiceAccounts, Secrets and ClusterRoleBindings, and check a ServiceAccount's permissions by impersonating it.
- A network path from the pods of the control-plane cluster to the API server of each workload cluster, over HTTPS.
- The `kubectl ome` plugin on your `PATH`. See [kubectl-ome overview and install](../../reference/kubectl-ome/overview.md).

</div>

## How the control plane reaches a workload cluster

A WorkloadCluster is a cluster-scoped object on the control-plane cluster, with the short name `wlc`. Its `spec.clusterSource` says how to connect to the workload cluster, with exactly one of two fields: `kubeConfig` names a Secret that holds a kubeconfig, and `clusterProfileRef` names a SIG-Multicluster ClusterProfile, which OME [doesn't support yet](#register-through-a-clusterprofile).

When multi-cluster is on, the WorkloadCluster controller reads each Secret, checks the kubeconfig in it, and sends one `/version` request to the cluster's API server with it. It writes the result into the WorkloadCluster's `Ready` condition, and checks again every minute by default. Placement considers only the WorkloadClusters whose `Ready` is `True`, and acts on each workload cluster as the identity in its kubeconfig. The `/version` request needs no permissions of its own, so `Ready` doesn't show whether that identity can do what placement needs: [Step 2](#step-2-give-the-control-plane-access) grants the permissions, and [Step 3](#step-3-store-a-kubeconfig-for-each-workload-cluster) checks them.

The controller runs each kubeconfig from the control plane, so it refuses the credential shapes that are unsafe to run there, with the reason `BadKubeConfig`:

| Refused | Use instead |
| --- | --- |
| An exec credential plugin | An inline token or client certificate, or allow the plugin, as [Controller manager flags](../../reference/operate-ome/controller-manager-flags.md#multi-cluster) describes. |
| An auth-provider plugin, basic auth or a token file | An inline `token`. |
| Client certificate and key files | Inline `client-certificate-data` and `client-key-data`. |
| A CA file, or `insecure-skip-tls-verify` | Inline `certificate-authority-data`. |
| A `server` that isn't an `https://` URL with a valid host name or IP address | An `https://` URL. |

The controller checks some of these in every user and cluster of the file, not only in the current context, so keep the file to one cluster, one user and one context, as Step 3 builds it.

## Step 1: Turn on the control-plane role

Set these values in the values file that you install `ome-resources` with on the control-plane cluster:

```yaml title="values.yaml"
ome:
  multicluster:
    enabled: true
    role: control-plane
    config:
      placement:
        memberOperatorNamespace: ome
```

| Value | What it sets |
| --- | --- |
| `ome.multicluster.enabled` | Runs the multi-cluster controllers, among them the WorkloadCluster controller. The chart passes the other multi-cluster flags only when it's `true`. |
| `ome.multicluster.role` | `control-plane` makes this cluster place InferenceServices on the workload clusters instead of running their pods. It turns off the controllers that serve on this cluster, and one webhook: see [What the control-plane role turns off](../../reference/operate-ome/controller-manager-flags.md#what-the-control-plane-role-turns-off). |
| `ome.multicluster.config.placement.memberOperatorNamespace` | The namespace that OME runs in on the workload clusters, `ome` here. Placement reads each workload cluster's `inferenceservice-config` ConfigMap and pinned runtime revisions there. With the control-plane role, the chart refuses to render without it, and the manager refuses to start. |

Keep the other values that you installed with in the same file: `helm upgrade` sets the values that aren't in it back to the chart's defaults. When several control planes share a workload cluster, also give each its own `ome.multicluster.placementControlPlaneID`, as [Controller manager flags](../../reference/operate-ome/controller-manager-flags.md#multi-cluster) describes.

Upgrade the release with the chart version that you already run, 1.3.0 here:

```bash
helm upgrade --install ome oci://ghcr.io/moirai-internal/charts/ome-resources \
  --kube-context hub --namespace ome --version 1.3.0 -f values.yaml
```

The new flags restart the manager. Wait for the rollout:

```bash
kubectl rollout status deployment ome-controller-manager -n ome --context hub
```

```output
deployment "ome-controller-manager" successfully rolled out
```

If it fails, see [The controller rollout doesn't finish](#the-controller-rollout-doesnt-finish). Then check the manager's multi-cluster flags:

```bash
kubectl get deployment ome-controller-manager -n ome --context hub \
  -o jsonpath='{range .spec.template.spec.containers[?(@.name=="manager")].args[*]}{@}{"\n"}{end}' | grep multicluster
```

```output
--enable-multicluster
--multicluster-role=control-plane
```

## Step 2: Give the control plane access

The `ome-resources` chart on each workload cluster defines what the control plane may do there, in the ClusterRole `ome-multicluster-access`. It creates no identity or token: those come from you or your platform. These steps give the control plane a ServiceAccount, `ome-control-plane`, on each workload cluster.

Create the ServiceAccounts:

```bash
kubectl create serviceaccount ome-control-plane -n ome --context cluster-a
kubectl create serviceaccount ome-control-plane -n ome --context cluster-b
```

```output
serviceaccount/ome-control-plane created
serviceaccount/ome-control-plane created
```

Then add these values to the values file that you install `ome-resources` with on the workload clusters:

```yaml title="workload-values.yaml"
ome:
  multiclusterAccess:
    enabled: true
    subjects:
      - kind: ServiceAccount
        name: ome-control-plane
        namespace: ome
```

`enabled: true` installs the ClusterRole `ome-multicluster-access`. It lets the control plane create, update and delete InferenceServices, and read what placement and the endpoint publisher check on the cluster: InferenceReplicas, pods, PodGroups, runtimes, models, pinned runtime revisions, the `inferenceservice-config` ConfigMap, AcceleratorQuotas, Kueue ResourceFlavors, RuntimeClasses, and Gateway API Gateways and HTTPRoutes. `subjects` binds the role to existing Users, Groups or ServiceAccounts, with a ClusterRoleBinding of the same name, and a ServiceAccount needs its `namespace`. Leave `subjects` empty to bind the role yourself.

Upgrade each workload cluster's release, with the chart version that it runs. As on the control plane, keep that cluster's other values in the file:

```bash
helm upgrade --install ome oci://ghcr.io/moirai-internal/charts/ome-resources \
  --kube-context cluster-a --namespace ome --version 1.3.0 -f workload-values.yaml
helm upgrade --install ome oci://ghcr.io/moirai-internal/charts/ome-resources \
  --kube-context cluster-b --namespace ome --version 1.3.0 -f workload-values.yaml
```

Helm upgrades each release and reports its status as `deployed`. Check that the ServiceAccount on `cluster-a` can create InferenceServices:

```bash
kubectl auth can-i create inferenceservices.ome.io -n prod \
  --as=system:serviceaccount:ome:ome-control-plane --context cluster-a
```

```output
yes
```

Run it again with `--context cluster-b`. If it prints `no`, see [The access check prints no](#the-access-check-prints-no).

## Step 3: Store a kubeconfig for each workload cluster

Give each ServiceAccount a token. Kubernetes writes a token for the ServiceAccount, and the cluster's CA certificate, into a Secret of the type `kubernetes.io/service-account-token`:

```yaml title="ome-control-plane-token.yaml"
apiVersion: v1
kind: Secret
metadata:
  name: ome-control-plane-token
  namespace: ome
  annotations:
    kubernetes.io/service-account.name: ome-control-plane
type: kubernetes.io/service-account-token
```

```bash
kubectl apply -f ome-control-plane-token.yaml --context cluster-a
kubectl apply -f ome-control-plane-token.yaml --context cluster-b
```

```output
secret/ome-control-plane-token created
secret/ome-control-plane-token created
```

!!! warning "This token doesn't expire"
    Anyone who reads the token, or the kubeconfig that you build from it, can act as `ome-control-plane` on the workload cluster until you delete the token's Secret. Keep the kubeconfig Secrets on the control-plane cluster readable by administrators only. For short-lived tokens, use an exec credential plugin instead: the `ome-resources` value `ome.multicluster.execCredentials.enabled` allows one, as [Controller manager flags](../../reference/operate-ome/controller-manager-flags.md#multi-cluster) describes, and the plugin's binary has to be in the manager image.

Build a kubeconfig for `cluster-a` from its token, its CA certificate and the API server address that your own context uses:

```bash
kubectl get secret ome-control-plane-token -n ome --context cluster-a \
  -o jsonpath='{.data.ca\.crt}' | base64 -d > cluster-a-ca.crt
TOKEN=$(kubectl get secret ome-control-plane-token -n ome --context cluster-a -o jsonpath='{.data.token}' | base64 -d)
SERVER=$(kubectl config view --minify --context cluster-a -o jsonpath='{.clusters[0].cluster.server}')
kubectl config set-cluster cluster-a --kubeconfig=cluster-a.kubeconfig \
  --server="$SERVER" --certificate-authority=cluster-a-ca.crt --embed-certs=true
kubectl config set-credentials ome-control-plane --kubeconfig=cluster-a.kubeconfig --token="$TOKEN"
kubectl config set-context cluster-a --kubeconfig=cluster-a.kubeconfig \
  --cluster=cluster-a --user=ome-control-plane
kubectl config use-context cluster-a --kubeconfig=cluster-a.kubeconfig
```

```output
Cluster "cluster-a" set.
User "ome-control-plane" set.
Context "cluster-a" created.
Switched to context "cluster-a".
```

`--embed-certs` copies the CA certificate into the file as `certificate-authority-data`, since OME refuses a CA file. The control-plane cluster's pods have to reach the address in `SERVER` over HTTPS, so set another one when your own context goes through a local proxy or tunnel. The file must have a current context, which `use-context` sets.

Check the file. With it, `kubectl` acts as the control plane will:

```bash
kubectl auth can-i create inferenceservices.ome.io -n prod --kubeconfig=cluster-a.kubeconfig
```

```output
yes
```

Repeat these commands for `cluster-b`, with `cluster-b` in place of `cluster-a` throughout. Then store each kubeconfig in a Secret on the control-plane cluster, under the key `kubeconfig`:

```bash
kubectl create secret generic cluster-a-kubeconfig -n ome --context hub --from-file=kubeconfig=cluster-a.kubeconfig
kubectl create secret generic cluster-b-kubeconfig -n ome --context hub --from-file=kubeconfig=cluster-b.kubeconfig
```

```output
secret/cluster-a-kubeconfig created
secret/cluster-b-kubeconfig created
```

The manager can read Secrets in every namespace, and `ome` keeps these next to it. Then delete your local copies of the tokens:

```bash
rm cluster-a.kubeconfig cluster-a-ca.crt cluster-b.kubeconfig cluster-b-ca.crt
```

The command prints nothing.

## Step 4: Register the workload clusters

Create a WorkloadCluster for each workload cluster, on the control-plane cluster:

```yaml title="workload-clusters.yaml"
apiVersion: ome.io/v1beta1
kind: WorkloadCluster
metadata:
  name: cluster-a
spec:
  clusterSource:
    kubeConfig:
      secretRef:
        name: cluster-a-kubeconfig
        namespace: ome
      key: kubeconfig
---
apiVersion: ome.io/v1beta1
kind: WorkloadCluster
metadata:
  name: cluster-b
spec:
  clusterSource:
    kubeConfig:
      secretRef:
        name: cluster-b-kubeconfig
        namespace: ome
      key: kubeconfig
```

| Field | What it sets |
| --- | --- |
| `metadata.name` | The cluster's name in multi-cluster serving. A placement's `matchFields` select it by this name, and the entries of a [TrafficMap](../../concepts/rollouts-and-traffic/traffic-map.md) and `kubectl ome traffic drain --workload-cluster` name it. |
| `spec.clusterSource.kubeConfig.secretRef` | The Secret's `name` and `namespace`. Set both: the API server accepts a reference without a namespace, but `kubectl ome cluster status` reports it as `Invalid`. |
| `spec.clusterSource.kubeConfig.key` | The Secret's key that holds the kubeconfig, `kubeconfig` by default. |

Labels are optional. An InferenceService's placement selects WorkloadClusters by label with `matchExpressions`, as well as by name, and two labels declare that a cluster can resolve AutoscalerPolicies or RolloutPolicies: see [WorkloadCluster labels](../../reference/api/labels-and-annotations.md#workloadcluster-labels).

Apply the file:

```bash
kubectl apply -f workload-clusters.yaml --context hub
```

```output
workloadcluster.ome.io/cluster-a created
workloadcluster.ome.io/cluster-b created
```

The controller checks a new WorkloadCluster at once. If the API server rejects one, see [The API server rejects a WorkloadCluster](#the-api-server-rejects-a-workloadcluster).

## Step 5: Check the workload clusters

[`kubectl ome cluster status`](../../reference/kubectl-ome/cluster.md) shows the `Ready` condition that the controller wrote for each WorkloadCluster:

```bash
kubectl ome cluster status --context hub
```

```output
CLUSTER          DECLARED           READY     FRESHNESS   CONDITIONS
@ observation    Complete           -         -           -
@ availability   -                  -         -           -
@ sources        returned=2         kept=2    max=64      cut=false
@ pages          seen=1/2           calls=1   cap=4       size=32
cluster-a        KubeConfigSecret   True      Current     Reported
cluster-b        KubeConfigSecret   True      Current     Reported
```

DECLARED `KubeConfigSecret` means that the spec names a kubeconfig Secret. READY `True` with FRESHNESS `Current` means that the controller's last check, made for the WorkloadCluster's current spec, reached the cluster, or that checks have been failing for less than a grace period, which the reason tells apart. The rows marked `@` describe the read itself: see [Output fields](../../reference/kubectl-ome/cluster.md#status-output-fields).

`kubectl ome cluster status` shows every reason other than `ConnectionFailed` as `Other`, a known bug, so read the reason with `kubectl get`:

```bash
kubectl get workloadclusters --context hub \
  -o custom-columns='NAME:.metadata.name,READY:.status.conditions[?(@.type=="Ready")].status,REASON:.status.conditions[?(@.type=="Ready")].reason'
```

```output
NAME        READY   REASON
cluster-a   True    Reachable
cluster-b   True    Reachable
```

`Reachable` means that the controller read the kubeconfig and reached the cluster. Placement can now use both clusters. If a cluster isn't `True`, see [Troubleshooting](#troubleshooting).

## Replace a cluster's kubeconfig

To rotate a token or fix a kubeconfig, build the new file as in [Step 3](#step-3-store-a-kubeconfig-for-each-workload-cluster), and replace the Secret's data with it:

```bash
kubectl create secret generic cluster-a-kubeconfig -n ome --context hub \
  --from-file=kubeconfig=cluster-a.kubeconfig --dry-run=client -o yaml | kubectl replace --context hub -f -
```

```output
secret/cluster-a-kubeconfig replaced
```

The controller watches the Secrets that WorkloadClusters name. It checks the cluster again right after the change, and once the new kubeconfig reaches the cluster, it connects with it.

## Register through a ClusterProfile

The API also takes a reference to a SIG-Multicluster ClusterProfile, in `spec.clusterSource.clusterProfileRef`, in place of a kubeconfig Secret. The controller doesn't resolve it yet: it sets `Ready` to `False`, with the reason `ClusterProfileUnsupported` and the message `clusterProfileRef is not yet supported; use kubeConfig`, so placement never uses the cluster. Register clusters through kubeconfig Secrets until it does. This WorkloadCluster names the ClusterProfile `cluster-b`:

```yaml title="cluster-b-profile.yaml"
apiVersion: ome.io/v1beta1
kind: WorkloadCluster
metadata:
  name: cluster-b
spec:
  clusterSource:
    clusterProfileRef:
      name: cluster-b
```

`kubectl ome cluster status` reports such a WorkloadCluster as declared through a ClusterProfile, and not ready:

```bash
kubectl ome cluster status cluster-b --context hub
```

```output
CLUSTER          DECLARED         READY     FRESHNESS   CONDITIONS
@ observation    Complete         -         -           -
@ availability   -                -         -           -
@ sources        returned=1       kept=1    max=1       cut=false
@ pages          seen=1/1         calls=1   cap=1       size=1
cluster-b        ClusterProfile   False     Current     Reported
```

## Troubleshooting

### The chart refuses to render

`helm upgrade` fails before it changes anything, with an error that ends in one of these messages:

| Error ends with | Fix |
| --- | --- |
| `ome.multicluster.role=control-plane requires ome.multicluster.config.placement.memberOperatorNamespace, the namespace of each member's inferenceservice-config` | Set `memberOperatorNamespace`, as in [Step 1](#step-1-turn-on-the-control-plane-role). |
| `ome.multiclusterAccess.subjects kind must be User, Group or ServiceAccount` | Fix the subject's `kind`. |
| `ome.multiclusterAccess.subjects name is required` | Give the subject a `name`. |
| `ome.multiclusterAccess ServiceAccount subject namespace is required` | Give the ServiceAccount subject its `namespace`. |

### The controller rollout doesn't finish

The manager exits at startup when a multi-cluster setting in the `inferenceservice-config` ConfigMap is unusable, so `kubectl rollout status` fails at the deployment's progress deadline. The log names each unusable setting:

```bash
kubectl logs -n ome -l control-plane=ome-controller-manager --tail=-1 --context hub | grep 'invalid multi-cluster configuration'
```

The rest of each line says which setting breaks which rule. [The manager rollout doesn't finish](../operate-ome/configure-the-controller.md#the-manager-rollout-doesnt-finish) lists the other startup errors.

### The access check prints no

`kubectl auth can-i` prints `no` when the ClusterRoleBinding `ome-multicluster-access` doesn't name the ServiceAccount. Check its subjects:

```bash
kubectl get clusterrolebinding ome-multicluster-access --context cluster-a -o jsonpath='{.subjects}{"\n"}'
```

```output
[{"kind":"ServiceAccount","name":"ome-control-plane","namespace":"ome"}]
```

If the binding doesn't exist, or names another identity, fix `subjects` in `workload-values.yaml`, and upgrade the release again, as in [Step 2](#step-2-give-the-control-plane-access).

### A WorkloadCluster has no Ready condition

`kubectl ome cluster status` shows READY `Unknown`, FRESHNESS `Unobserved` and CONDITIONS `Missing` for it, here for `cluster-b`:

```output
CLUSTER          DECLARED           READY     FRESHNESS    CONDITIONS
@ observation    Complete           -         -            -
@ availability   -                  -         -            -
@ sources        returned=2         kept=2    max=64       cut=false
@ pages          seen=1/2           calls=1   cap=4        size=32
cluster-a        KubeConfigSecret   True      Current      Reported
cluster-b        KubeConfigSecret   Unknown   Unobserved   Missing
```

No controller has checked the cluster. The WorkloadCluster controller runs only in a manager with multi-cluster on, so check the manager's flags on the cluster where you created the WorkloadCluster, as in [Step 1](#step-1-turn-on-the-control-plane-role).

### READY is False

Read the reason and the message of the `Ready` condition:

```bash
kubectl get workloadcluster cluster-b --context hub \
  -o jsonpath='{range .status.conditions[?(@.type=="Ready")]}{.status}{" "}{.reason}{": "}{.message}{"\n"}{end}'
```

```output
False SecretNotFound: kubeconfig Secret ome/cluster-b-kubeconfig not found
```

| Reason | Message | Fix |
| --- | --- | --- |
| `SecretNotFound` | `kubeconfig Secret ome/cluster-b-kubeconfig not found` | Create the Secret, as in [Step 3](#step-3-store-a-kubeconfig-for-each-workload-cluster), or fix `secretRef`. The controller checks the cluster again as soon as the Secret appears. |
| `BadKubeConfig` | `Secret ome/cluster-b-kubeconfig has no "kubeconfig" key` | The key that `key` names is missing from the Secret, or empty. Store the kubeconfig under it. |
| `BadKubeConfig` | Starts with `parse kubeconfig:` | The data isn't a kubeconfig that OME can load, for example because it has no current context. Build it again, as in Step 3. |
| `BadKubeConfig` | Names a refused credential or setting, such as `kubeconfig cluster "cluster-b" uses a certificate-authority file path; use certificate-authority-data instead` | Change it, as the table in [How the control plane reaches a workload cluster](#how-the-control-plane-reaches-a-workload-cluster) shows. A message that ends in `(enable --allow-exec-credentials)`, or in `is not in the allowed list`, names an exec credential plugin that the control plane doesn't allow. |
| `ConnectionFailed` | Starts with `connect to cluster:` | The `/version` request failed: the control-plane cluster's pods can't reach the API server, its certificate doesn't match the CA data, or it refused the token. The rest of the message is the request's error. |
| `ConnectionFailed` | Starts with `reading kubeconfig Secret` | The control-plane cluster's own API server failed to return the Secret. |
| `ConnectionFailed` | Starts with `workloadcluster "cluster-b": build remote client:` | The cluster answered, but the controller couldn't set up its client for it. |
| `ClusterProfileUnsupported` | `clusterProfileRef is not yet supported; use kubeConfig` | Register the cluster through a kubeconfig Secret. See [Register through a ClusterProfile](#register-through-a-clusterprofile). |

To change the kubeconfig, see [Replace a cluster's kubeconfig](#replace-a-clusters-kubeconfig). The controller checks the cluster again right after the Secret changes. Otherwise, by default, it checks a cluster that fails with `ConnectionFailed` again after a wait that doubles with each failure in a row, from 5 seconds up to 5 minutes 20 seconds, and a cluster that fails for another reason every minute.

### READY is True, with the reason ProbeFailedRetrying

The cluster was reachable, and checks of it have been failing for less than the grace period, 2 minutes by default. The message starts with `transient probe failure, holding connection within grace period:`, and the rest is the failure. Until the period runs out, OME keeps its connection to the cluster, and placement keeps using it. If the checks keep failing, `Ready` turns `False`, with the reason `ConnectionFailed`. [Notice a lost workload cluster sooner](../operate-ome/configure-the-controller.md#notice-a-lost-workload-cluster-sooner) explains the timing and how to change it.

### FRESHNESS is Stale

The WorkloadCluster's spec changed after the controller last wrote its `Ready` condition, so READY describes the old spec. The controller checks a changed WorkloadCluster at once, so a FRESHNESS that stays `Stale` suggests that the controller isn't running: check the manager on the control-plane cluster.

### The API server rejects a WorkloadCluster

`kubectl apply` fails with a message that ends in `exactly one of kubeConfig or clusterProfileRef must be set`. The WorkloadCluster's `spec.clusterSource` sets both `kubeConfig` and `clusterProfileRef`, or neither. Keep `kubeConfig` alone.

## Clean up

If you placed InferenceServices on these clusters, delete them on the control-plane cluster first, and wait until they're gone. OME removes their copies from the workload clusters through its connections to them, and it has no connection to a cluster whose WorkloadCluster you've deleted.

Delete the WorkloadClusters and their Secrets:

```bash
kubectl delete -f workload-clusters.yaml --context hub
kubectl delete secret cluster-a-kubeconfig cluster-b-kubeconfig -n ome --context hub
```

```output
workloadcluster.ome.io "cluster-a" deleted
workloadcluster.ome.io "cluster-b" deleted
secret "cluster-a-kubeconfig" deleted from ome namespace
secret "cluster-b-kubeconfig" deleted from ome namespace
```

On each workload cluster, delete the token and the ServiceAccount. For `cluster-a`:

```bash
kubectl delete secret ome-control-plane-token -n ome --context cluster-a
kubectl delete serviceaccount ome-control-plane -n ome --context cluster-a
```

```output
secret "ome-control-plane-token" deleted from ome namespace
serviceaccount "ome-control-plane" deleted from ome namespace
```

Run the same commands with `--context cluster-b`. Then remove the `multiclusterAccess` values from the workload clusters' values file, and the `multicluster` values from the control-plane cluster's, and upgrade each release again.

## Next steps

- [Multi-cluster overview](overview.md#placement): place an InferenceService on the workload clusters.
- [Traffic map](../../concepts/rollouts-and-traffic/traffic-map.md#turn-on-routing): turn on routing, so that OME works out each workload cluster's share of a placed service's traffic.
- [Publish a global endpoint](publish-a-global-endpoint.md): give a placed service one hostname for all its workload clusters.
- [Notice a lost workload cluster sooner](../operate-ome/configure-the-controller.md#notice-a-lost-workload-cluster-sooner): change how often OME checks the workload clusters, and how long it waits before it disconnects one.
- [`kubectl ome cluster`](../../reference/kubectl-ome/cluster.md): every field of the status report.
