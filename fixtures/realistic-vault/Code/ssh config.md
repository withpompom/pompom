---
tags:
  - code/tools
---

Just realized the lab gateway ProxyJump config is broken after the network changeover. Need to fix this before I can remote into the GPU nodes for training runs.

```
Host lab-gateway
  HostName gateway.lab.ac.uk
  User qiao.lin
  IdentityFile ~/.ssh/id_rsa

Host gpu-node-1
  HostName 192.168.1.45
  User qiao.lin
  ProxyJump lab-gateway
  IdentityFile ~/.ssh/id_rsa
```

Also VS Code remote keeps timing out. Check if the gateway public key auth is still valid. Ask Marta or Tom if they have the updated gateway IP.
