---
tags:
  - code/tools
---

## Two weeks of neovim

Tried switching after getting frustrated with VS Code lag over ssh. Set up Lunarvim, got LSP working for Python, remapped things to muscle memory. Honestly? The experience was smooth. Editing is snappier, especially over [[ssh config]] on the GPU nodes. No waiting for the whole IDE to catch up when I'm working remotely. Pairing it with [[tmux basics]] made the workflow actually coherent - split panes, detach and come back to things, all in the terminal.

The speed difference is real:

| Scenario | VS Code | Neovim |
|----------|---------|--------|
| Local edits | fine | imperceptibly faster |
| Over SSH | noticeable lag | responsive |
| File navigation | instant | instant |
| Starting up | slow | immediate |

## What I missed

The debugger. This is the thing. I can set breakpoints and step through code in VS Code with my eyes closed. In neovim I'm back to print debugging and pdb in the terminal, which feels like stepping backward. For robot manipulation code - especially when Wei or Tom asks me to check something in their simulation - I need to see variable state, call stacks, the whole picture.

Also: the integrated terminal workflow in VS Code just works. I'm not context switching as much. With neovim + tmux, it's powerful but requires more discipline. I keep forgetting whether I'm in split or detached mode.

## Verdict

Staying with VS Code for actual Python work. The debugger is non-negotiable for the kind of bug hunting I do. But I'm keeping neovim for quick edits, config files, things on the GPU nodes where latency matters. Best of both worlds, even if it's less aesthetically pure. Maybe revisit this in a year when nvim-dap is less finicky.
