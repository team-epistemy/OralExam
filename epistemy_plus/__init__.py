"""Epistemy+ — pharmacy oral-exam pilot (shadow mode).

Records, transcribes and rubric-scores a real oral exam alongside the professor, who
still examines and grades as usual. Reuses the Epistemy platform (React/Vite front end,
rubric scoring on Vertex/Gemini, Cloud Run + Postgres, the professor-voice speaker
split); the new work is device-first audio capture, medical speech recognition, and the
200-student exam day. See epistemy_plus/README.md for the sprint plan mapping.
"""
