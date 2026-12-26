# Windows 11 Quick Start

## Requirements

- Docker Desktop with WSL 2 enabled (Docker Engine 28.0 or newer, Compose v2).
- A trusted computer and authorised local lab. Check that the lab's Docker subnets do not conflict with LAN or VPN routes.
- Git and Python 3.14 are useful for obtaining the checkout and running optional host tests; Python is not required for Docker-only operation.

## Build and Start

In PowerShell, open the root of the HydroShield release checkout:

```powershell
docker compose build plant
docker compose up -d --wait
```

The initial build requires internet. Release 1.1.0 builds the shared `hydroshield:1.1.0` image; five services should become healthy.

Open [http://127.0.0.1:8000](http://127.0.0.1:8000) in Edge or Chrome. Confirm the **Live** indicator and normal water supply. Follow the [demo guide](demo_guide.md) for the three scenarios and recovery.

Stop with:

```powershell
docker compose down
```

Keep the interface on localhost. It has no user authentication.

## Verify the Lab

With the stack running:

```powershell
docker compose ps
foreach ($r in "attacker","guard","verifier","plant","hmi") { docker compose exec -T $r python -m evaluation.isolation_check $r }
```

Expect five healthy services and all assessed isolation checks to pass. The HMI internet connectivity line is informational.

For offline operation, first build the image, disconnect from the internet, and run `docker compose down` followed by `docker compose up -d --wait`. Reload the browser. No external browser assets are required.

## Optional Engineering Tests

Use a host virtual environment for tests rather than installing tools into the hardened runtime:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python -m pytest
```

Optional automated browser checks require Node.js and an initial internet connection:

```powershell
npm install --no-save playwright
npx playwright install chromium
node evaluation/story_check.js http://127.0.0.1:8000
node evaluation/ui_check.js http://127.0.0.1:8000
```

These checks reset the lab; do not run them during a demonstration. Historical and current release results are distinguished in [Validation Results](test_results.md).

## Troubleshooting

| Symptom | Action |
|---|---|
| Docker unavailable | Start Docker Desktop and wait for the engine. |
| Live data lost | Check `docker compose ps` and `docker compose logs`; restart the affected service. |
| Unexpected lab state | Use Restart in the interface, or stop and restart the stack. |
| Interlock latched | Use Request Reset only when the PLC's recovery readiness conditions are satisfied. |

For a loopback-only fallback, stop the Docker lab, activate the host virtual environment and run `python run_local.py`. Open the same local URL. Stop with Ctrl+C. **Loopback does not provide Docker network isolation.**
