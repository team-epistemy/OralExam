"""EventBridge Scheduler → ECS RunTask trigger for the deadline-scheduler tick.

The tick does no network I/O of its own, so instead of exposing /internal/scheduler/
tick to a cron we run it as a scheduled one-off Fargate task (command `scheduler-tick`,
see backend/app/main.py) — the same pattern as the migrate task. This module:
  1. registers a single-container tick task def copied from the live service task def
     (so it inherits the full env + injected secrets), command overridden to
     `scheduler-tick`, ports/worker stripped;
  2. ensures an IAM role EventBridge Scheduler assumes (ecs:RunTask + iam:PassRole);
  3. creates/updates an EventBridge schedule that RunTask's it on a cadence.

Idempotent. Apply:
  AWS_PROFILE=default EPISTEMY_ACCOUNT=883353268066 PYTHONPATH=. python3 -m infra.scheduler_trigger
Override the cadence with SCHEDULER_TICK_RATE (default "rate(15 minutes)").
"""
from __future__ import annotations

import json
import os

import boto3

from backend.config import Settings

DEFAULT_RATE = "rate(15 minutes)"


def _tick_family(settings: Settings) -> str:
    return f"epistemy-m3-tick-{settings.env}"


def _schedule_name(settings: Settings) -> str:
    return f"epistemy-scheduler-tick-{settings.env}"


def _role_name(settings: Settings) -> str:
    return f"epistemy-sched-invoke-{settings.env}"


def register_tick_task_def(ecs, settings: Settings) -> str:
    """Register a single-container tick task def by copying the service's http
    container (full env + secrets) and overriding the command to `scheduler-tick`."""
    svc = ecs.describe_services(cluster=settings.cluster_name,
                                services=[settings.service_name])["services"][0]
    td = ecs.describe_task_definition(taskDefinition=svc["taskDefinition"])["taskDefinition"]
    http = next(c for c in td["containerDefinitions"] if c["name"] == "http")
    container = {**http, "name": "tick", "command": ["scheduler-tick"]}
    container.pop("portMappings", None)
    kwargs = {
        "family": _tick_family(settings), "networkMode": "awsvpc",
        "requiresCompatibilities": ["FARGATE"], "cpu": td["cpu"], "memory": td["memory"],
        "executionRoleArn": td["executionRoleArn"], "taskRoleArn": td["taskRoleArn"],
        "containerDefinitions": [container],
    }
    arn = ecs.register_task_definition(**kwargs)["taskDefinition"]["taskDefinitionArn"]
    print(f"  registered tick task def {arn.split('/')[-1]}")
    return arn


def ensure_invocation_role(iam, settings: Settings, task_role_arn: str,
                           exec_role_arn: str) -> str:
    """IAM role EventBridge Scheduler assumes to RunTask the tick (ecs:RunTask +
    iam:PassRole on the task & execution roles)."""
    name = _role_name(settings)
    trust = {"Version": "2012-10-17", "Statement": [{
        "Effect": "Allow", "Principal": {"Service": "scheduler.amazonaws.com"},
        "Action": "sts:AssumeRole"}]}
    try:
        arn = iam.create_role(RoleName=name,
                              AssumeRolePolicyDocument=json.dumps(trust))["Role"]["Arn"]
        print(f"  created invocation role {name}")
    except iam.exceptions.EntityAlreadyExistsException:
        arn = iam.get_role(RoleName=name)["Role"]["Arn"]
    policy = {"Version": "2012-10-17", "Statement": [
        {"Effect": "Allow", "Action": "ecs:RunTask", "Resource": "*"},
        {"Effect": "Allow", "Action": "iam:PassRole",
         "Resource": [task_role_arn, exec_role_arn]},
    ]}
    iam.put_role_policy(RoleName=name, PolicyName="run-tick",
                        PolicyDocument=json.dumps(policy))
    return arn


def _network_config(ecs, settings: Settings) -> dict:
    """Reuse the running service's awsvpc config (subnets + SG + public-ip)."""
    svc = ecs.describe_services(cluster=settings.cluster_name,
                                services=[settings.service_name])["services"][0]
    return svc["networkConfiguration"]["awsvpcConfiguration"]


def ensure_schedule(scheduler, settings: Settings, cluster_arn: str,
                    tick_td_arn: str, awsvpc: dict, role_arn: str, rate: str) -> None:
    name = _schedule_name(settings)
    target = {
        "Arn": cluster_arn, "RoleArn": role_arn,
        "EcsParameters": {
            "TaskDefinitionArn": tick_td_arn, "LaunchType": "FARGATE", "TaskCount": 1,
            "NetworkConfiguration": {"awsvpcConfiguration": {
                "Subnets": awsvpc["subnets"],
                "SecurityGroups": awsvpc.get("securityGroups", []),
                "AssignPublicIp": awsvpc.get("assignPublicIp", "DISABLED")}},
        },
    }
    kwargs = dict(Name=name, ScheduleExpression=rate, State="ENABLED",
                  FlexibleTimeWindow={"Mode": "OFF"}, Target=target)
    try:
        scheduler.create_schedule(**kwargs)
        print(f"  created schedule {name} ({rate})")
    except scheduler.exceptions.ConflictException:
        scheduler.update_schedule(**kwargs)
        print(f"  updated schedule {name} ({rate})")


def main() -> None:
    settings = Settings()
    session = boto3.Session(region_name=settings.region)
    ecs = session.client("ecs")
    iam = session.client("iam")
    scheduler = session.client("scheduler")

    tick_td_arn = register_tick_task_def(ecs, settings)
    td = ecs.describe_task_definition(taskDefinition=tick_td_arn)["taskDefinition"]
    role_arn = ensure_invocation_role(iam, settings, td["taskRoleArn"], td["executionRoleArn"])
    awsvpc = _network_config(ecs, settings)
    cluster_arn = ecs.describe_clusters(
        clusters=[settings.cluster_name])["clusters"][0]["clusterArn"]
    rate = os.getenv("SCHEDULER_TICK_RATE", DEFAULT_RATE)
    ensure_schedule(scheduler, settings, cluster_arn, tick_td_arn, awsvpc, role_arn, rate)
    print(f"scheduler tick wired: {_schedule_name(settings)} -> {_tick_family(settings)}")


if __name__ == "__main__":
    main()
