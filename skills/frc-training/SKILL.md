---
name: frc-training
description: "Launch Agent FRC student training in a browser when someone asks for a first-session workshop, training UI, classroom exercise, or practice demo. Use the invented training field or a supplied reviewed team profile."
---

# Launch student training

Run the bundled [training launcher](../../scripts/launch-training.mjs) with Node from the installed plugin. Resolve `<plugin-root>` as the directory two levels above this skill's folder. Launch locally by default. For an explicitly public or Pages demo request, open or link to the [training page](https://ehartye.github.io/agent-frc/training.html).

```sh
node "<plugin-root>/scripts/launch-training.mjs"
```

Use the practice field by default. When the user supplies a reviewed Field Lab profile for the team's own session, add `--profile "<profile.json>"`. Use that profile as given. The launch needs no rules conversion or kernel update.

The launcher reports the path, URL, mode and whether it opened the browser. If the browser cannot open, give the student the reported URL. Use `--no-open` when the user requests a link or a test without opening a window.

Tell the student to open the Field Lab from the workshop, compare two runs with one changed assumption, and download the Markdown study. The student chooses the requirement and experiment. The workshop and export run locally with no server or project edits.

For creating or updating the team's rules and Field Lab, use [Case Study](../frc-case-study/SKILL.md). For toolchain checks, use [Setup](../frc-setup/SKILL.md).
