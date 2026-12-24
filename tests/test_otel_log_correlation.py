"""OT-13: trace id is stamped onto log records so logs link to their trace."""
import logging

from backend.observability import configure_tracing, install_log_correlation, journey_span
from backend.observability.tracing import _TraceContextFilter


def test_filter_stamps_trace_id_inside_a_span():
    configure_tracing()  # ensure an SDK provider so the span has a real trace id
    f = _TraceContextFilter()
    rec = logging.LogRecord("x", logging.INFO, __file__, 1, "msg", None, None)
    with journey_span("t"):
        f.filter(rec)
    assert rec.otelTraceID != "0" and len(rec.otelTraceID) == 32
    assert rec.otelSpanID != "0" and len(rec.otelSpanID) == 16


def test_filter_defaults_to_zero_outside_a_span():
    f = _TraceContextFilter()
    rec = logging.LogRecord("x", logging.INFO, __file__, 1, "msg", None, None)
    f.filter(rec)
    assert rec.otelTraceID == "0" and rec.otelSpanID == "0"


def test_install_is_idempotent():
    root = logging.getLogger()
    install_log_correlation(); install_log_correlation()
    for h in root.handlers:
        assert sum(isinstance(fl, _TraceContextFilter) for fl in h.filters) <= 1
