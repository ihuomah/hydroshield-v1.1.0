# Third-Party Notices

HydroShield is an independently developed, proprietary engineering project. Its original source code, documentation and project assets are subject to the terms set out in the [HydroShield Licence](LICENSE).

Third-party software, dependencies, bundled components and referenced frameworks remain subject to their respective licences and applicable terms of use.

This document identifies the third-party technologies used or referenced within HydroShield and their associated licensing information.

## Python Dependencies

The table records declared licences for the exact distributions in [requirements.txt](requirements.txt), checked against the downloaded wheel metadata and included licence files on 22 December 2026. The download was for Linux x86-64 and Python 3.12. Other distribution variants may include additional component notices.

| Package | Version | Licence |
|---|---|---|
| annotated-doc | 0.0.7 | MIT |
| annotated-types | 0.8.0 | MIT |
| anyio | 4.16.0 | MIT |
| click | 8.5.1 | BSD-3-Clause |
| colorama | 0.4.6 | BSD-3-Clause |
| fastapi | 0.165.0 | MIT |
| h11 | 0.16.0 | MIT |
| idna | 3.20 | BSD-3-Clause |
| iniconfig | 2.3.1 | MIT |
| opentelemetry-api | 1.45.2 | Apache-2.0 |
| packaging | 26.3 | Apache-2.0 OR BSD-2-Clause |
| pluggy | 1.7.0 | MIT |
| pydantic | 2.14.4 | MIT |
| pydantic_core | 2.50.5 | MIT |
| Pygments | 2.21.0 | BSD-2-Clause |
| pymodbus | 3.16.2 | BSD-3-Clause |
| pytest | 9.2.0 | MIT |
| PyYAML | 6.0.3 | MIT |
| starlette | 1.10.0 | BSD-3-Clause |
| typing-inspection | 0.4.5 | MIT |
| typing_extensions | 4.16.0 | PSF-2.0 |
| uvicorn | 0.54.0 | BSD-3-Clause |
| websockets | 17.4 | BSD-3-Clause |

The source repository does not distribute the wheel archives or installed dependencies. Refer to each package's original licence and copyright notices for its exact terms, including any notices for bundled components. If distributing a built container or a dependency bundle, preserve those notices and review the complete image's operating-system and runtime components separately.

## Container Environment and Testing Tools

- The Dockerfile references the [official Python container image](https://hub.docker.com/_/python), pinned by digest. Python, the image's operating-system packages and any bundled software retain their respective licences. The image itself is not redistributed in this source repository.
- [Playwright](https://github.com/microsoft/playwright) (Apache-2.0) and its supported Chromium browser are optional external test tools installed separately. Browser components retain their own licences.

## Frameworks and Trademarks

MITRE ATT&CK® and ATT&CK® are registered trademarks of The MITRE Corporation. HydroShield references the ICS knowledge base for the simulated behaviour mapping and does not imply MITRE affiliation, endorsement or certification. See [MITRE's terms of use](https://attack.mitre.org/resources/terms-of-use/) and [legal and branding guidance](https://attack.mitre.org/resources/legal-and-branding/).

## Original Project Assets

HydroShield represents a fictional industrial water facility. The digital twin uses project-specific SVG and JavaScript, without incorporating third-party imagery or external browser libraries.

The interface graphics, simulation visualisations, screenshots and evaluation charts are original project assets or are derived from HydroShield's simulated process and recorded evaluation data.
