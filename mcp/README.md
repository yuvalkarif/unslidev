# unslidev-mcp

Lets a local MCP client (Claude Code, Claude Desktop, Cursor) edit a
[Slidev](https://sli.dev) deck open in [unslidev](https://yuvalkarif.github.io/unslidev/),
which runs Slidev in a browser tab.

```sh
claude mcp add unslidev -- npx -y unslidev-mcp
```

Then open unslidev and click **Connect agent** in the status bar. The relay is
a stdio MCP server that also listens on `127.0.0.1:7330`, and the tab dials it:

```
claude ── stdio ── unslidev-mcp ── ws://localhost:7330/page ── tab
```

The tools read and edit slides and project files, move between slides, take a
screenshot of the rendered slide, read the dev server's console, and serve
Slidev's own agent skill. Each edit to `slides.md` is a single undo in the editor.

- **Several sessions** share one port: the first relay holds it and the others join it.
- **Several tabs:** `list_decks` lists them, and each tool takes an optional `deck`.
- **Remote dev machine:** forward the port to the machine with the browser,
  like `ssh -L 7330:localhost:7330 <host>`.
- `UNSLIDEV_MCP_PORT` changes the port. `UNSLIDEV_MCP_ORIGINS` adds origins a tab may connect from.

More in the [unslidev README](https://github.com/yuvalkarif/unslidev#edit-with-an-agent).
