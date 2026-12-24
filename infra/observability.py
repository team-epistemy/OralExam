"""OT-12: CloudWatch dashboard + SLO alarms for the dev service.

X-Ray gives the service map and per-journey trace latency automatically (the
ADOT collector from OT-01 ships spans there). This adds the CloudWatch side:
a dashboard of the ALB's golden signals and two SLO alarms (p95 latency, 5XX
rate) — the fast "is the service healthy / did a deploy make exams slower"
view, complementing the trace-level drill-down in X-Ray.

Idempotent: put_dashboard / put_metric_alarm overwrite. Alarms carry no SNS
action by default (visible in the console; wire a topic via --alarm-topic to
get notified). Run:  AWS_PROFILE=default python -m infra.observability
"""
from __future__ import annotations

import argparse
import json

import boto3

from backend.config import Settings

# SLO thresholds (dev). Tune per journey once X-Ray shows real p95s.
LATENCY_P95_SECONDS = 5.0      # exam turns should return well under this
ERROR_5XX_PER_5MIN = 10        # a handful of 5XXs in 5 min is worth a look


def _alb_dimensions(session, settings: Settings):
    """Resolve the CloudWatch dimension strings for the ALB + target group."""
    elbv2 = session.client("elbv2", region_name=settings.region)
    tg = elbv2.describe_target_groups(Names=[settings.target_group_name])["TargetGroups"][0]
    tg_dim = tg["TargetGroupArn"].split(":")[-1]              # targetgroup/<name>/<id>
    lb_dim = tg["LoadBalancerArns"][0].split("loadbalancer/")[-1]  # app/<name>/<id>
    return lb_dim, tg_dim


def _dashboard_body(region: str, lb: str, tg: str) -> str:
    def metric(title, stat, metric_name):
        return {
            "type": "metric", "width": 12, "height": 6,
            "properties": {
                "title": title, "region": region, "stat": stat, "period": 60,
                "metrics": [["AWS/ApplicationELB", metric_name,
                             "LoadBalancer", lb, "TargetGroup", tg]],
            },
        }
    return json.dumps({"widgets": [
        {"type": "text", "width": 24, "height": 2, "properties": {"markdown":
            "# Epistemy — service health (OT-12)\n"
            "ALB golden signals below. **Traces / service map / per-journey latency "
            "live in X-Ray** (populated by the ADOT collector)."}},
        metric("Latency p95 (s)", "p95", "TargetResponseTime"),
        metric("5XX count", "Sum", "HTTPCode_Target_5XX_Count"),
        metric("Request count", "Sum", "RequestCount"),
        metric("Healthy hosts", "Average", "HealthyHostCount"),
    ]})


def apply(settings: Settings, alarm_topic: str = "") -> dict:
    session = boto3.Session()
    cw = session.client("cloudwatch", region_name=settings.region)
    lb, tg = _alb_dimensions(session, settings)
    dims = [{"Name": "LoadBalancer", "Value": lb}, {"Name": "TargetGroup", "Value": tg}]
    actions = [alarm_topic] if alarm_topic else []

    name = f"{settings.service_name}-observability"
    cw.put_dashboard(DashboardName=name, DashboardBody=_dashboard_body(settings.region, lb, tg))

    cw.put_metric_alarm(
        AlarmName=f"{settings.service_name}-latency-p95-high",
        AlarmDescription="SLO: ALB p95 target response time too high (exams feel slow).",
        Namespace="AWS/ApplicationELB", MetricName="TargetResponseTime",
        Dimensions=dims, ExtendedStatistic="p95", Period=60, EvaluationPeriods=3,
        Threshold=LATENCY_P95_SECONDS, ComparisonOperator="GreaterThanThreshold",
        TreatMissingData="notBreaching", AlarmActions=actions)

    cw.put_metric_alarm(
        AlarmName=f"{settings.service_name}-5xx-high",
        AlarmDescription="SLO: too many target 5XX responses (server errors).",
        Namespace="AWS/ApplicationELB", MetricName="HTTPCode_Target_5XX_Count",
        Dimensions=dims, Statistic="Sum", Period=300, EvaluationPeriods=1,
        Threshold=ERROR_5XX_PER_5MIN, ComparisonOperator="GreaterThanThreshold",
        TreatMissingData="notBreaching", AlarmActions=actions)

    return {"dashboard": name, "alarms": [f"{settings.service_name}-latency-p95-high",
                                          f"{settings.service_name}-5xx-high"],
            "load_balancer": lb, "target_group": tg}


def main() -> None:
    p = argparse.ArgumentParser(description="Create CloudWatch dashboard + SLO alarms (OT-12)")
    p.add_argument("--account", default="883353268066")
    p.add_argument("--env", default="dev")
    p.add_argument("--alarm-topic", default="", help="SNS topic ARN for alarm notifications (optional)")
    args = p.parse_args()
    out = apply(Settings(account_id=args.account, env=args.env), args.alarm_topic)
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
