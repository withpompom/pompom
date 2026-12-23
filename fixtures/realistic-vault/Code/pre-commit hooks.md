# pre-commit hooks

ruff and end-of-file-fixer running fine. need to add notebook output stripper - annoying to have cell outputs in git diffs. #code/tools

```yaml
- repo: https://github.com/nbQA-dev/nbQA
  rev: 1.7.0
  hooks:
    - id: nbqa-ruff
    - id: nbqa-black
- repo: https://github.com/kynan/nbstripout
  rev: 0.7.1
  hooks:
    - id: nbstripout
```

ask Priya if she uses this already
