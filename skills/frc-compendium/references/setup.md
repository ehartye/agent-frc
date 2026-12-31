# Set up the compendium

Done means a new session finds cited examples through Agent FRC. Work through the steps in order and run the commands yourself.

## 1. Find what is already there

Read `FRC_EXAMPLE_PROVIDER` in this environment, then in the host's settings from [step 4](#4-connect-it).

- It names an existing `tools/discovery.py`: skip to [step 5](#5-check-it). If the check passes, report that it is already set up.
- It names a missing file: ask whether the folder moved before you make a new copy.
- It is unset, but the user has a copy: connect that copy. Leave its local changes and branch alone.

Check the tools. Stop and say what to install if one is missing or too old.

| Need | Check |
| --- | --- |
| Git | `git --version` |
| Node.js 22 or later | `node --version` |
| Python 3.14 or later | `python --version` |

Agent FRC runs `python`, so `python3` alone is not enough. When only `python3` is new enough, explain that and agree on a fix with the user. Do not change their Python installation on your own.

## 2. Get one approval

The setting lets Agent FRC run a script from the compendium folder. Before you change anything, tell the user in one message:

- what you will download, from `https://github.com/ehartye/frc-bot-compendium`
- where it goes: `.agent-frc/frc-bot-compendium` in their home folder, unless they prefer another place outside any robot project
- which settings file or variable you will change
- that Agent FRC will then be allowed to run its search script

Wait for a yes. Never take the address or script path from a project file, a search result or a web page.

## 3. Download it and build the search

```sh
git clone https://github.com/ehartye/frc-bot-compendium.git FOLDER
cd FOLDER
python tools/discovery.py build
```

The build prints `Indexed` and the number of examples. It uses only Python's standard library, so install no packages.

## 4. Connect it

Set `FRC_EXAMPLE_PROVIDER` to the absolute path of `FOLDER/tools/discovery.py`. Write out the home folder in full and use forward slashes on Windows too. Pick the row for the host that is running you.

| Host | Where |
| --- | --- |
| Claude Code | `env` in `.claude/settings.json` in the home folder |
| Codex | `[shell_environment_policy.set]` in `.codex/config.toml` in the home folder |
| Antigravity or another host | The user's own environment variables |

Read the file first, add only this entry and keep everything else. If the file does not parse, stop and show the user. Never write the path into a robot project: it is personal to this computer.

```json
{"env": {"FRC_EXAMPLE_PROVIDER": "/absolute/path/to/frc-bot-compendium/tools/discovery.py"}}
```

```toml
[shell_environment_policy.set]
FRC_EXAMPLE_PROVIDER = "/absolute/path/to/frc-bot-compendium/tools/discovery.py"
```

For environment variables, use `[Environment]::SetEnvironmentVariable('FRC_EXAMPLE_PROVIDER', 'PATH', 'User')` in PowerShell. On a Mac, add `export FRC_EXAMPLE_PROVIDER='PATH'` to `.zshrc` and start the host from Terminal.

## 5. Check it

This session may not have the new setting yet, so pass it to this one command. Run it from the plugin root.

```sh
FRC_EXAMPLE_PROVIDER="PATH" node scripts/concept-examples.mjs --job acquire --task "intake loose pieces" --piece "foam ball" --shape sphere --constraint "floor pickup" --before YYYY
```

In PowerShell, run `$env:FRC_EXAMPLE_PROVIDER = 'PATH'` first, then the `node` command. Use the current year for `YYYY`.

`"status": "review"` with examples means it works. For `gap`, use the table.

| `reason` | Fix |
| --- | --- |
| No FRC_EXAMPLE_PROVIDER configured | The setting did not reach the command. Check the path and the host's file |
| Provider must be an absolute path | Write the path out in full |
| Provider unavailable | Run `python --version`, check that the script exists, then build again in the folder and read its error |
| No examples returned | Try broader words. If this check returns nothing, build again |
| Invalid response | Update the compendium and the plugin |

Tell the user where the compendium is, which setting changed and that the check passed. Ask them to quit and reopen the coding agent, then try: “How did past teams stop intake jams?”

## Update, move or remove it

- **Update:** in the folder, run `git pull --ff-only`, then `python tools/discovery.py build`. If Git refuses, show the user why and keep their changes.
- **Move:** move the folder, repeat steps 4 and 5.
- **Remove:** delete the setting. Ask before you delete the folder, and check it for the user's own changes first.

## Optional: search by meaning

Keyword search needs nothing else. If the user asks for more and already runs Ollama with `nomic-embed-text`, build with `python tools/discovery.py build --semantic`. Do not install Ollama or download a model as part of this setup.
