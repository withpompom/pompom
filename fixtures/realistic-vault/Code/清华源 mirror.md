---
id: cqwabysnk6
tags:
  - code
  - code/tools
---

# 清华源 mirror

在成都爸妈家网速慢得要死，PyPI 装什么都像在下电影。用清华源快很多。

pip 的话就改 ~/.pip/pip.conf:

```ini
[global]
index-url = https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple
```

uv 更简单，直接命令行加 flag:

```bash
uv pip install --index-url https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple <package>
```

或者改 .python-version 旁边的 uv.lock 里的 index。具体见 [[uv cheatsheet]]。

每次 [[回成都清单]] 记得提前测试一下网络，免得到了才发现镜像也挂了。
