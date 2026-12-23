---
id: zmkxcg86rt
tags:
  - code/python
---

tmp_path gives a fresh temp directory per test. Use it for dataset loader tests instead of hardcoding paths.

Parametrised fixtures for testing different input formats:

```python
@pytest.fixture(params=['csv', 'json', 'parquet'])
def data_format(request):
    return request.param
```

Then pass `data_format` to test function - runs test three times automatically. Cleaner than writing separate tests for each format.

Remember: tmp_path is Path object, convert to string if the loader expects it.
