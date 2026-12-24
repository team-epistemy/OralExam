"""ECS Fargate cluster, task definition, and service creators for M3."""
from __future__ import annotations
from typing import Dict, List

from botocore.exceptions import ClientError


def ensure_cluster(ecs, name: str) -> str:
    """Create the ECS cluster if absent and return its ARN."""
    found = ecs.describe_clusters(clusters=[name]).get("clusters", [])
    active = [c for c in found if c.get("status") == "ACTIVE"]
    if active:
        return active[0]["clusterArn"]
    return ecs.create_cluster(clusterName=name)["cluster"]["clusterArn"]


LOG_RETENTION_DAYS = 7


def ensure_log_group(logs, name: str) -> None:
    """Create the CloudWatch log group, tolerating prior existence.

    Retention is set every run, not just on creation: a group created without it
    keeps events forever, which is unbounded cost for logs nobody reads after a week.
    """
    try:
        logs.create_log_group(logGroupName=name)
    except ClientError:
        pass
    try:
        logs.put_retention_policy(logGroupName=name,
                                  retentionInDays=LOG_RETENTION_DAYS)
    except ClientError:
        pass  # group may be managed elsewhere; retention is not worth failing a deploy


def register_task_def(ecs, family: str, image: str, role_arn: str,
                      exec_arn: str, region: str, log_group: str,
                      env: List[Dict] = None, secrets: List[Dict] = None) -> str:
    """Register a Fargate task def running HTTP and worker containers. `secrets` is an
    ECS secret-injection list ({name, valueFrom}) applied to both containers so the
    plaintext value never enters the task-def JSON."""
    resp = ecs.register_task_definition(
        family=family, networkMode="awsvpc",
        requiresCompatibilities=["FARGATE"], cpu="512", memory="1024",
        executionRoleArn=exec_arn, taskRoleArn=role_arn,
        containerDefinitions=_containers(image, region, log_group, env or [], secrets or []))
    return resp["taskDefinition"]["taskDefinitionArn"]


def _containers(image: str, region: str, log_group: str,
                env: List[Dict], secrets: List[Dict] = None) -> List[Dict]:
    """HTTP (port 8080) + SQS worker, plus the ADOT collector sidecar (OT-01).

    The app containers export OTLP to the collector over localhost; the collector
    forwards spans to AWS X-Ray. Keeping the exporter at the collector edge (not
    in app code) is what keeps a future GCP move to a collector-config change.
    """
    app_env = env + [
        {"name": "OTEL_EXPORTER_OTLP_ENDPOINT", "value": "http://localhost:4318"},
        {"name": "OTEL_EXPORTER_OTLP_PROTOCOL", "value": "http/protobuf"},
    ]
    return [
        _container("http", image, region, log_group, ["serve"], app_env, port=8080, secrets=secrets),
        _container("worker", image, region, log_group, ["worker"], app_env, secrets=secrets),
        _collector_container(region, log_group),
    ]


# AWS Distro for OpenTelemetry collector image (no local build needed).
_ADOT_IMAGE = "public.ecr.aws/aws-observability/aws-otel-collector:latest"


def _collector_container(region: str, log_group: str) -> Dict:
    """ADOT collector sidecar: OTLP in (4317/4318) → AWS X-Ray out.

    Non-essential so a collector hiccup never kills the task (telemetry must not
    take the app down). Config is passed inline via AOT_CONFIG_CONTENT.
    """
    # Tail sampling (OT-14): keep 100% of error + slow traces, sample the rest at
    # 20%. decision_wait lets a trace's spans arrive before the keep/drop call.
    config = (
        "receivers:\n"
        "  otlp:\n"
        "    protocols:\n"
        "      grpc:\n"
        "        endpoint: 0.0.0.0:4317\n"
        "      http:\n"
        "        endpoint: 0.0.0.0:4318\n"
        "processors:\n"
        "  tail_sampling:\n"
        "    decision_wait: 5s\n"
        "    policies:\n"
        "      - name: errors\n"
        "        type: status_code\n"
        "        status_code: {status_codes: [ERROR]}\n"
        "      - name: slow\n"
        "        type: latency\n"
        "        latency: {threshold_ms: 1000}\n"
        "      - name: sample-rest\n"
        "        type: probabilistic\n"
        "        probabilistic: {sampling_percentage: 20}\n"
        "  batch:\n"
        "exporters:\n"
        "  awsxray:\n"
        f"    region: {region}\n"
        # Index the dot-free session alias as an X-Ray annotation so the admin
        # Traces page can search by it. X-Ray can't filter annotation keys with
        # dots, so the app emits epistemy_session_id alongside epistemy.session.id
        # (see _INDEX_ALIASES in backend/observability) and we index the alias.
        "    indexed_attributes: [epistemy_session_id]\n"
        "service:\n"
        "  pipelines:\n"
        "    traces:\n"
        "      receivers: [otlp]\n"
        "      processors: [tail_sampling, batch]\n"
        "      exporters: [awsxray]\n"
    )
    return {
        "name": "aws-otel-collector",
        "image": _ADOT_IMAGE,
        "essential": False,
        "environment": [{"name": "AOT_CONFIG_CONTENT", "value": config}],
        "logConfiguration": _log_config(region, log_group, "otel-collector"),
    }


def _container(name: str, image: str, region: str, log_group: str,
               command: List[str], env: List[Dict], port: int = None,
               secrets: List[Dict] = None) -> Dict:
    """Build one container definition with env, secrets, and awslogs configured."""
    spec = {"name": name, "image": image, "essential": True,
            "command": command, "environment": env,
            "logConfiguration": _log_config(region, log_group, name)}
    if secrets:
        spec["secrets"] = secrets
    if port:
        spec["portMappings"] = [{"containerPort": port, "protocol": "tcp"}]
    return spec


def _log_config(region: str, log_group: str, stream: str) -> Dict:
    return {"logDriver": "awslogs", "options": {
        "awslogs-group": log_group, "awslogs-region": region,
        "awslogs-stream-prefix": stream}}


def ensure_service(ecs, cluster: str, service: str, task_def: str,
                   subnets: List[str], security_groups: List[str],
                   target_group_arn: str = None) -> str:
    """Create or update a Fargate service running one task.

    When `target_group_arn` is supplied the service registers the `http`
    container (port 8080) behind the ALB target group.
    """
    load_balancers = _load_balancers(target_group_arn)
    if _service_active(ecs, cluster, service):
        ecs.update_service(cluster=cluster, service=service, taskDefinition=task_def,
                           networkConfiguration=_net(subnets, security_groups))
        return service
    kwargs = dict(cluster=cluster, serviceName=service, taskDefinition=task_def,
                  desiredCount=1, launchType="FARGATE",
                  networkConfiguration=_net(subnets, security_groups))
    if load_balancers:
        kwargs["loadBalancers"] = load_balancers
        kwargs["healthCheckGracePeriodSeconds"] = 120
    ecs.create_service(**kwargs)
    return service


def _load_balancers(target_group_arn: str) -> List[Dict]:
    """Build the loadBalancers block binding the http container to the TG."""
    if not target_group_arn:
        return []
    return [{"targetGroupArn": target_group_arn,
             "containerName": "http", "containerPort": 8080}]


def _service_active(ecs, cluster: str, service: str) -> bool:
    """True when a non-inactive service already exists."""
    found = ecs.describe_services(cluster=cluster,
                                  services=[service]).get("services", [])
    return any(s.get("status") != "INACTIVE" for s in found)


def _net(subnets: List[str], security_groups: List[str]) -> Dict:
    """Public IP so tasks in the default VPC can reach ECR and AWS APIs."""
    return {"awsvpcConfiguration": {
        "subnets": subnets, "securityGroups": security_groups,
        "assignPublicIp": "ENABLED"}}
