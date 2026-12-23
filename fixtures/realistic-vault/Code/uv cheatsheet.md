---
tags:
  - code/tools
  - code/python
---

## Daily commands

`uv init` to start. `uv add` for packages - faster than pip or conda. `uv sync` to lock and install from pyproject.toml, much cleaner workflow than the old conda days.

`uv run script.py` to execute without activating a venv first. This alone saves me from half the environment headaches.

For the gripper project specifically: `uv add numpy scikit-learn pillow` and it's done in seconds. Compare that to the 40 minute solve time I got with conda last month - I just gave up and switched to uv. Never looking back.

```
uv add torch torchvision --index-url https://download.pytorch.org/whl/cu118
```

That works too if you need custom indexes, which I do for PyTorch.

## Python versions

Pin it early: `uv python pin 3.11` in the gripper project because 3.12 has some incompatibilities with older torch versions that Tom and Wei need. This lives in .python-version and is actually respected by uv.

To check what's installed locally: `uv python list`. To sync to a specific version: `uv sync --python 3.11`.

Much less fiddly than conda's version management, honestly.

## Gotchas

The lockfile (uv.lock) should be committed. It's basically the modern requirements.txt, except properly versioned.

If you're on the university cluster, the CUDA modules still require conda - uv doesn't play nicely with environment modules yet. So that one exception remains, but for anything local or on the lab machines, uv is the move. See [[conda is dead]] for my full thoughts.

`uv add` modifies pyproject.toml immediately. No separate requirements file to keep in sync like pip. You either love this or you're used to the old way.

Sometimes editable installs trip me up. `-e .` isn't the uv idiom. Use `uv add -e .` or just `uv sync` if you're developing the current package.
