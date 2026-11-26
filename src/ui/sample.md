---
theme: default
title: Hello, unslidev
info: |
  A Slidev deck, served by a real Slidev dev server
  running inside a Linux VM compiled to WebAssembly.
class: text-center
transition: slide-left
mdc: true
---

# Hello, unslidev

Slidev, running in a Linux kernel in your browser tab

<div class="pt-12 opacity-75">
  Edit the markdown on the left. The preview hot-reloads.
</div>

---

# What is happening here?

<v-clicks>

- A **Linux kernel** compiled to WebAssembly boots in this tab
- It mounts a filesystem image that contains Node.js and Slidev
- `slidev dev` runs inside that VM, on your machine
- This preview is that dev server, with real HMR

</v-clicks>

<div v-click class="mt-8 text-sm opacity-60">
No servers were harmed in the making of this slide.
</div>

---
layout: two-cols
---

# Two columns

The left column holds the main content.

- Layouts come from the theme
- `::right::` starts the second slot
- Frontmatter sets the layout for each slide

::right::

<div class="pl-8 pt-16">

> Slidev is a slides maker for developers: markdown in, slides out.

</div>

---

# Code with line highlighting

```ts {2,5|7-9|all}
import { createSlidevGuest } from "./guest"

const guest = createSlidevGuest()
guest.onStatus((s) => console.log(s.phase, s.message))
await guest.start(markdown)

// every keystroke, debounced
editor.onChange((md) => guest.writeSlides(md))
const url = guest.previewUrl("/3")
```

Press the right arrow key to step through the highlighted lines.

---

# Boot timeline

| Phase      | What runs                          | Rough time |
| ---------- | ---------------------------------- | ---------- |
| `booting`  | Linux kernel + Alpine userland     | seconds    |
| `mounting` | Slidev runtime image (erofs)       | seconds    |
| `starting` | `slidev dev` under emulation       | ~1 minute  |
| `ready`    | Vite HMR, straight into this tab   | instant    |

---
layout: center
class: text-center
---

# Your turn

Change a heading, add a slide with `---`, and watch it update.

[Slidev docs](https://sli.dev) · [unkernel](https://github.com/pithings/unkernel)
