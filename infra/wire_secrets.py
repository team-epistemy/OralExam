"""Wire the server signing secrets into the running ECS service, then roll it.

Covers two secrets both read as env-var VALUES by the app:
  - EPISTEMY_JOIN_SESSION_SECRET  — signs student join sessions (S-E-1.1)
  - EPISTEMY_SCHEDULER_SECRET     — guards the deadline-scheduler tick

The VALUE is taken from the deploy host's env (so the operator generates it; it never
lives in code), stored in Secrets Manager, and injected back into the container as an
env var via ECS-native `secrets` (so the plaintext never enters the task-def JSON).
The script copies the service's CURRENT task def, adds the `secrets` block to each
container, registers a new revision, and points the service at it. Idempotent: re-run
to rotate (set a new value and run again). A secret whose env var is unset is skipped.

Usage:
  export EPISTEMY_JOIN_SESSION_SECRET="$(openssl rand -base64 48)"
  export EPISTEMY_SCHEDULER_SECRET="$(openssl rand -base64 48)"
  AWS_PROFILE=default EPISTEMY_ACCOUNT=883353268066 PYTHONPATH=. python3 -m infra.wire_secrets
"""
from __future__ import annotations

import os

import boto3

from backend.config import Settings

# (env var the operator sets = value) -> (Secrets Manager name, env var the app reads)
_SPECS = [
    ("EPISTEMY_JOIN_SESSION_SECRET", lambda s: s.join_session_secret_name),
    ("EPISTEMY_SCHEDULER_SECRET", lambda s: s.scheduler_secret_name),
]


def _ensure_secret(sm, name: str, value: str) -> str:
    """Create or update the secret and return its ARN."""
    try:
        return sm.create_secret(Name=name, SecretString=value)["ARN"]
    except sm.exceptions.ResourceExistsException:
        sm.put_secret_value(SecretId=name, SecretString=value)
        return sm.describe_secret(SecretId=name)["ARN"]


def _register_revision(ecs, td: dict, inject: list) -> str:
    """Register a new revision of `td` with `inject` (name/valueFrom) added to each
    container's secrets, merged with any already present (by env-var name)."""
    containers = []
    for c in td["containerDefinitions"]:
        existing = {s["name"]: s for s in c.get("secrets", [])}
        for s in inject:
            existing[s["name"]] = s
        containers.append({**c, "secrets": list(existing.values())})
    kwargs = {
        "family": td["family"],
        "networkMode": td.get("networkMode", "awsvpc"),
        "requiresCompatibilities": td.get("requiresCompatibilities", ["FARGATE"]),
        "cpu": td["cpu"], "memory": td["memory"],
        "executionRoleArn": td["executionRoleArn"],
        "taskRoleArn": td["taskRoleArn"],
        "containerDefinitions": containers,
    }
    if td.get("volumes"):
        kwargs["volumes"] = td["volumes"]
    return ecs.register_task_definition(**kwargs)["taskDefinition"]["taskDefinitionArn"]


def main() -> None:
    settings = Settings()
    session = boto3.Session(region_name=settings.region)
    sm = session.client("secretsmanager")
    ecs = session.client("ecs")

    inject = []
    for env_var, name_of in _SPECS:
        value = os.getenv(env_var)
        name = name_of(settings)
        if not value:
            print(f"  skip {env_var}: not set in env (leaving any existing secret as-is)")
            continue
        arn = _ensure_secret(sm, name, value)
        inject.append({"name": env_var, "valueFrom": arn})
        print(f"  stored {name} and will inject it as {env_var}")

    if not inject:
        print("No secret values provided — nothing to wire. Set the env vars and re-run.")
        return

    svc = ecs.describe_services(cluster=settings.cluster_name,
                                services=[settings.service_name])["services"][0]
    td = ecs.describe_task_definition(
        taskDefinition=svc["taskDefinition"])["taskDefinition"]
    new_arn = _register_revision(ecs, td, inject)
    print(f"registered {new_arn.split('/')[-1]}")
    ecs.update_service(cluster=settings.cluster_name, service=settings.service_name,
                       taskDefinition=new_arn, forceNewDeployment=True)
    print(f"service {settings.service_name} now rolling onto the new revision")


if __name__ == "__main__":
    main()
