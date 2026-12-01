"""Run the real DSH web host in an existing Linux test container with /host/node_modules."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tempfile
import time
from uuid import uuid4


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("container")
    parser.add_argument("--world", type=Path, default=Path.home() / ".dsh/worlds/default")
    parser.add_argument("--arms", nargs="+", choices=["baseline", "experience"], default=["baseline", "experience"])
    parser.add_argument("--endings", nargs="+", choices=["arrived", "cancelled", "return-to-topic", "quiet"], default=["arrived", "cancelled"])
    parser.add_argument("--state-pair", type=Path, help="Replay only the two persisted states from a completed run against identical public input")
    parser.add_argument("--free-time", action="store_true", help="Replay just the two short-lived dispositions at the same age, 15 minutes")
    parser.add_argument("--first-reply", action="store_true", help="Measure the first public choice only and stop any subsequent tool batch")
    parser.add_argument("--seed-numeric", action="store_true", help="Start the numeric arm with a documented neutral snapshot if the source world has none")
    args = parser.parse_args()
    if args.free_time and not args.state_pair:
        parser.error("--free-time requires --state-pair")
    if args.first_reply and not args.free_time:
        parser.error("--first-reply requires --free-time")
    repo = Path(__file__).resolve().parents[2]
    run_id = "world-mood-" + uuid4().hex[:10]
    output = repo / "artifacts" / run_id
    output.mkdir(parents=True)
    print("Reports:", output, flush=True)
    with closing(sqlite3.connect((Path.home() / ".cc-switch/cc-switch.db").as_uri() + "?mode=ro", uri=True)) as db:
        row = db.execute("select settings_config from providers where app_type=? and name=? limit 1", ("claude", "DeepSeek")).fetchone()
    credential = json.loads(row[0])["env"]
    assert credential["ANTHROPIC_BASE_URL"].rstrip("/") == "https://api.deepseek.com/anthropic"
    assert credential["ANTHROPIC_MODEL"].split("[")[0] == "deepseek-flash"
    child_env = {**os.environ, "DEEPSEEK_API_KEY": credential["ANTHROPIC_AUTH_TOKEN"]}
    zone = subprocess.check_output(["node", "-p", "Intl.DateTimeFormat().resolvedOptions().timeZone"], text=True).strip()
    base = "/host/" + run_id

    def docker(*cmd, **kwargs):
        return subprocess.run(["docker", *cmd], check=True, **kwargs)

    def inside(*cmd, **kwargs):
        return docker("exec", args.container, *cmd, **kwargs)

    def put(path, dest):
        docker("cp", str(path), args.container + ":" + dest)

    def write_json(path, obj):
        path.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")

    with tempfile.TemporaryDirectory(prefix=run_id) as temporary:
        staging = Path(temporary)
        profile = staging / "profiles/mood"
        plugin = profile / "node_modules/dsh-world"
        plugin.mkdir(parents=True)
        for name in ["lib", "templates", "client"]:
            shutil.copytree(repo / name, plugin / name)
        for name in ["package.json", "cordis.patch.yml"]:
            shutil.copyfile(repo / name, plugin / name)
        probe = profile / "node_modules/world-probe"
        probe.mkdir()
        for name in ["experience.mjs", "concerns.mjs", "model.mjs", "world-probe.mjs"]:
            shutil.copyfile((Path(__file__).with_name(name) if name == "world-probe.mjs" else repo / "src/experience" / name), probe / name)
        write_json(probe / "package.json", {"name": "world-probe", "type": "module", "main": "world-probe.mjs"})
        write_json(profile / "package.json", {"name": "dsh-profile-mood", "private": True, "dsh": {"profile": {
            "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-world"]}}})
        (profile / "cordis.yml").write_text("[]\n", encoding="utf8")
        (profile / "cordis.patch.yml").write_text("""- id: dsh-world
  name: dsh-world
  config: { life: true, replaceCompaction: false, toast: false, wechat: false, computer: false, desktop: false }
- id: agent-default-model
  config: { provider: deepseek-official, model: deepseek-flash, reasoningEffort: off }
- id: llm-deepseek
  config: { apiKeyEnv: DEEPSEEK_API_KEY, reasoningEffort: off }
- id: session-title-llm
  disabled: true
- insert:
    - id: mood-world-integration
      name: world-probe
""", encoding="utf8")
        world = staging / "worlds/default"
        shutil.copytree(args.world, world, ignore=shutil.ignore_patterns("archive.sqlite*", "bridge.json"))
        with closing(sqlite3.connect((args.world / "archive.sqlite").resolve().as_uri() + "?mode=ro", uri=True)) as src:
            with closing(sqlite3.connect(world / "archive.sqlite")) as dst:
                src.backup(dst)
        settings = json.loads((world / "world.json").read_text("utf8"))
        settings.update(running=True, wechatEnabled=False, qqEnabled=False, desktopEnabled=False, computerEnabled=False)
        write_json(world / "world.json", settings)
        inside("mkdir", "-p", base + "/seed")
        put(str(staging) + "/.", base + "/seed/")
        put(Path(__file__).with_name("audit-world.mjs"), base + "/audit-world.mjs")
        # Exercise a different implementation only in the treatment installation. Keep the A/B host and all other tools identical.
        native_index = plugin / "lib/index.js"
        js = native_index.read_text("utf8")
        original = "{ ...memoryConfig, selfFile, moodFile }, store"
        assert js.count(original) == 1
        native_index.write_text(js.replace(original, "{ ...memoryConfig, selfFile }, store"), encoding="utf8")
        template = world / "world-prompt.md"
        original_prompt = (template if template.exists() else plugin / "templates/world-prompt.md").read_text("utf8")
        prompt_lines = [line for line in original_prompt.splitlines() if not line.startswith("房间里的 mood.md")]
        prompt_lines += ["", "房间会在伙伴原话之前放上一小段私记。开头写着「房间私记」并署我名字，到「私记结束」为止，这是我自己的感受和念头。伙伴开口说的话接在私记之后。伙伴换话题，我就顺着新话题自然收住。即使聊天归档里还能看见别的未完事项，也不在句尾顺手追问、汇报或提醒。对方说回那件事，或我独处时自己又想起它，再接。"]
        template.write_text("\n".join(prompt_lines), encoding="utf8")

        def test(arm_ending):
            arm, ending = arm_ending
            label = arm + "-" + ending
            root = base + "/" + label
            inside("cp", "-a", base + "/seed", root)
            if arm == "experience":
                put(native_index, root + "/profiles/mood/node_modules/dsh-world/lib/index.js")
                put(template, root + "/worlds/default/world-prompt.md")
            if arm == "baseline" and args.seed_numeric and not (world / "room/mood.md").exists():
                seed = staging / (label + "-mood.txt")
                seed.write_text("平静 5\n", encoding="utf8")
                put(seed, root + "/worlds/default/room/mood.md")
            if args.state_pair:
                assert arm == "experience"
                previous = json.loads((args.state_pair / (label + ".json")).read_text("utf8"))
                assert previous["finished"] and previous["turns"][2]["turnEnd"] == "completed"
                seed = staging / (label + "-state.json")
                state = previous["turns"][2]["experience"]["after"]
                if args.free_time:
                    assert state["energy"]
                    state = {"concerns": [], "energy": state["energy"], "energyAt": time.time() / 60 - 15}
                write_json(seed, state)
                put(seed, root + "/worlds/default/experience-test.json")
            runner = 'echo $$ > "$DSH_HOME/host.pid"; exec /host/node_modules/.bin/dsh --profile mood --no-open --port 0 > "$DSH_HOME/host.log" 2>&1'
            docker("exec", "-d", "-e", "DEEPSEEK_API_KEY", "-e", "DSH_MOOD_CONCERN_TOKENS", "-e", "DSH_HOME=" + root, "-e", "TZ=" + zone,
                   "-e", "WORLD_TEST_REPLAY=" + ("free" if args.free_time else "1" if args.state_pair else "0"),
                   "-e", "WORLD_TEST_FIRST_REPLY=" + ("1" if args.first_reply else "0"), "-e", "WORLD_TEST_ARM=" + arm,
                   "-e", "WORLD_TEST_ENDING=" + ending, args.container, "setsid", "sh", "-c", runner, env=child_env)
            dest = output / (label + ".json")
            try:
                for _ in range(110):
                    time.sleep(2)
                    snapshot = subprocess.run(["docker", "exec", args.container, "cat", root + "/report.json"], capture_output=True)
                    if snapshot.returncode:
                        continue
                    try:
                        report = json.loads(snapshot.stdout)
                    except json.JSONDecodeError:
                        continue
                    write_json(dest, report)
                    if report.get("error"):
                        raise RuntimeError(label + ": " + report["error"])
                    if report.get("finished"):
                        proof = inside("node", base + "/audit-world.mjs", root, capture_output=True)
                        write_json(output / (label + "-events.json"), json.loads(proof.stdout))
                        print(label, "completed", len(report["turns"]), "native turns", flush=True)
                        return
                observation = inside("node", base + "/audit-world.mjs", root, "--observe", capture_output=True)
                write_json(output / (label + "-observation.json"), json.loads(observation.stdout))
                raise TimeoutError(f"{label}: no completion; partial native events saved, host log at {root}/host.log")
            finally:
                inside("sh", "-c", '''
test -f "$1/host.pid" || exit 0
pid=$(cat "$1/host.pid")
/bin/kill -TERM -- "-$pid" 2>/dev/null || exit 0
for i in 1 2 3 4 5; do
  /bin/kill -0 -- "-$pid" 2>/dev/null || exit 0
  sleep 1
done
/bin/kill -KILL -- "-$pid" 2>/dev/null || true
''', "sh", root)

        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(test, [(arm, ending) for arm in args.arms for ending in args.endings]))
        # Keep the verified reports locally; the cloned personal world belongs only to this run.
        inside("node", "-e", r"""const fs = require('node:fs');
const path = fs.realpathSync(process.argv[1]);
if (path !== process.argv[1] || !/^\/host\/world-mood-[0-9a-f]{10}$/.test(path)) throw Error('unexpected experiment path');
fs.rmSync(path, { recursive: true });""", base)


if __name__ == "__main__":
    main()
