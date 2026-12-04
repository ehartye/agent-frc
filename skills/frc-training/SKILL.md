---
name: frc-training
description: "Launch Agent FRC student training in a browser when someone asks for a first coding lesson, student workshop, classroom exercise, or training demo. The lesson takes a small Java fix from a failing case to a passing JUnit test."
---

# Launch student training

Run the bundled [training launcher](../../scripts/launch-training.mjs) with Node from the installed plugin. Resolve `<plugin-root>` as the directory two levels above this skill's folder. Launch locally by default. For an explicitly public or Pages demo request, open or link to the [training page](https://ehartye.github.io/agent-frc/training.html).

```sh
node "<plugin-root>/scripts/launch-training.mjs"
```

The launcher reports the lesson, path, URL and whether it opened the browser. If the browser cannot open, give the student the reported URL. Use `--no-open` when the user requests a local link or a test without opening a window.

Have the student predict which case fails and check it in the browser. For live coding, point them to the two Java downloads and the transfer instructions for a practice WPILib checkout with JUnit. The student makes the one-line fix. Launching the workshop opens the lesson and leaves the project files alone.

When asked to run actual checks or edit robot code, use [Robot Code](../frc-robot-code/SKILL.md). Report the browser exercise and project JUnit results at the level each reached. For toolchain checks, use [Setup](../frc-setup/SKILL.md). For building a Field Lab, use [Case Study](../frc-case-study/SKILL.md).
