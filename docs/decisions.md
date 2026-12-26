# Engineering Design Decisions

| Decision | Rationale and trade-off |
|---|---|
| Five services, one hardened image | Separate responsibilities while keeping deployment reproducible and offline-capable. Non-root execution, a read-only root filesystem and dropped capabilities reduce unnecessary runtime privilege. |
| Separate control, plant and safety networks | Reduce reachable attack paths and keep independent measurements outside the control network. Lab display and operations links are separate; HMI trust remains an assumption. |
| Independent water-balance monitoring | Complement command filtering with process integrity checks, without using simulator ground truth. Measurements share the simulated plant process; timestamped independent instruments would improve robustness. |
| Latched PLC interlock and conditional reset | Prioritise safe operation while making the availability cost of containment and the conditions for recovery explicit. |
| Deterministic model | Fixed seed and separate noise streams support repeatable comparisons across configurations. A simplified downstream demand makes service disruption measurable. |
| State-driven interface and replay | Make physical and security events understandable while retaining engineering evidence. The browser replays recorded data, not invented outcomes or live commands. |
| Alpine runtime hardening | Reduce image footprint and reported dependency/base-image findings without changing application logic. Validation remains point-in-time. |

[Architecture](architecture.md) · [Security Mechanisms](security_mechanisms.md) · [Validation Results](test_results.md) · [Limitations](limitations.md)
