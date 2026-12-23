---
id: ejdcp50706
---

# matplotlib for papers

Keep these rcParams handy for submission figures #code #code/python

```python
plt.rcParams.update({
    'figure.figsize': (3.5, 3),  # single column
    'font.size': 8,
    'pdf.fonttype': 42,
    'axes.labelsize': 8,
    'xtick.labelsize': 7,
    'ytick.labelsize': 7,
})
```

Colourblind palette: tab10 works ok, but check with `colorspacious` if doing proper work. Paul Tol's schemes better - grab from his site.

PDF output = `plt.savefig('fig.pdf', bbox_inches='tight')`. Always check the actual PDF looks right before submitting.
