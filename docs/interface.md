# Reading the Digital Twin

The interface presents physical process behaviour and cybersecurity decisions using the same live backend data in both Presentation Mode and Engineer View.

| Design choice | Engineering purpose |
|---|---|
| Separate cables and security indicators | Distinguish control, plant and safety paths and active protections. |
| Reported level versus actual level | Expose the impact of falsified readings; actual level is privileged simulation data. |
| State-driven visuals and captions | Reflect recorded command decisions, flow, overflow, detection and recovery rather than scripted outcomes. |
| Downstream supply display | Measure availability using simulated pump outflow, not inferred visual status. |
| Equipment popovers and Engineer View | Provide detailed measurements, legitimate operator controls and security telemetry. |
| Read-only replay | Review recorded events without changing the live plant. |
| Fresh run IDs and stale-data handling | Prevent prior incidents leaking across configurations; freeze the display when live data is lost. |

![Engineer View](screenshots/10-engineer-view.jpg)
