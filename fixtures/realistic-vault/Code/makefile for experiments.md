# makefile for experiments

```makefile
.PHONY: env train eval clean

env:
	python -m venv venv && source venv/bin/activate && pip install -e .

train:
	python -m experiments.train --config configs/$(CONFIG).yaml

eval:
	python -m experiments.eval --config configs/$(CONFIG).yaml

clean:
	find . -type d -name __pycache__ -exec rm -rf {} +
	find . -type f -name "*.pyc" -delete
	rm -rf venv build dist *.egg-info
```

Keeps me from retyping the same commands. Simpler than remembering shell aliases. Though wondering if justfile would be better - less Python ecosystem baggage? But make is already everywhere.

Config management ties into [[hydra or dataclasses]] - currently using plain YAML + tyro which is cleaner than Hydra for what we do.

#code #code/tools
