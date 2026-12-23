---
tags:
  - code/python
---

# 汉字练习表 script

写了个小 Python script 生成 printable 的田字格练习纸，现在能 batch generate PDF 了。之前手工画很麻烦。基本功能都有：可以指定字数、字体大小、grid spacing。想加个功能让它随机抽字或者按部首分类。

用在 [[汉字手写打卡]] 和 [[Handwriting practice log]] 上面。

```python
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4

def generate_practice_grid(characters, filename='practice.pdf'):
    c = canvas.Canvas(filename, pagesize=A4)
    x, y = 50, 750
    grid_size = 40
    
    for char in characters:
        c.rect(x, y, grid_size, grid_size)
        c.drawString(x + 5, y + 5, char)
        x += grid_size + 10
        if x > 550:
            x = 50
            y -= grid_size + 20
    
    c.save()
```

有点粗糙但能用。下次想加上四宫格的外框。
