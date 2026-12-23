Load CUDA first, then recreate env:

```bash
module load cuda/12.2
conda env create -f environment.yml -n world-model
```

See [[conda is dead]] - this is the exception since cluster doesn't have uv sorted yet. Documented on [[2026-09-04]]. #work/admin
