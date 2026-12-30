"""Summarize matched clips without mixing unsupported Arabic into Kyutai scores."""
import json
from pathlib import Path
import re
import statistics
import subprocess
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "outputs/benchmarks/asr-2026-12-08"


def normalize(text):
    text = unicodedata.normalize("NFKD", text.casefold())
    text = "".join(character for character in text if not unicodedata.combining(character))
    text = re.sub(r"\bchat\s+gpt\b", "chatgpt", text)
    text = re.sub(r"\bmr\.(?=\s|$)", "mister", text)
    return "".join(character if character.isalnum() or character.isspace() else " " for character in text).split()


def edit_distance(reference, hypothesis):
    row = list(range(len(hypothesis) + 1))
    for index, word in enumerate(reference, 1):
        following = [index]
        for position, prediction in enumerate(hypothesis, 1):
            following.append(min(following[-1] + 1, row[position] + 1,
                                 row[position - 1] + (word != prediction)))
        row = following
    return row[-1]


def group_score(rows):
    errors = sum(edit_distance(normalize(row["text"]), normalize(row["transcript"])) for row in rows)
    count = sum(len(normalize(row["text"])) for row in rows)
    return {"clips": len(rows), "words": count, "errors": errors,
            "wer_percent": 100 * errors / count if count else None,
            "median_compute_ms": 1000 * statistics.median(row["median_compute_seconds"] for row in rows) if rows else None}


datasets = {name: json.loads((OUT / (name + ".json")).read_text(encoding="utf-8"))
            for name in ["kyutai", "nano", "full"] if (OUT / (name + ".json")).exists()}
payload = {"models": {}}
for name, data in datasets.items():
    common = [row for row in data["results"] if row["language"] in ["en", "fr"] and row["text"]]
    natural = [row for row in common if row["category"].startswith("human")]
    commands = [row for row in common if row["command"]]
    payload["models"][name] = {
        "model": data["model"], "load_seconds": data["load_seconds"],
        "peak_allocated_gb": data["peak_allocated_gb"], "peak_reserved_gb": data["peak_reserved_gb"],
        "common_speech": group_score(common), "human_speech": group_score(natural),
        "clean_human_speech": group_score([row for row in natural if "noise" not in row["category"]]),
        "noisy_human_speech": group_score([row for row in natural if "noise" in row["category"]]),
        "english": group_score([row for row in common if row["language"] == "en"]),
        "french": group_score([row for row in common if row["language"] == "fr"]),
        "commands": group_score(commands),
        "arabic_extra": group_score([row for row in data["results"] if row["language"] == "ar"]),
        "silence_outputs": [{"id": row["id"], "text": row["transcript"]} for row in data["results"] if not row["text"]],
        "paced_checks": data.get("paced_checks", [])
    }
    request = [{"id": row["id"], "text": row["transcript"], "expected": row["command"]} for row in commands]
    script = '''import {readFileSync} from "node:fs";
import {parseDesktopAction} from "./src/desktop-actions.js";
const rows=JSON.parse(readFileSync(0,"utf8"));
const result=rows.map(row=>{
  const action=parseDesktopAction(row.text);
  const actual=action?.kind==="app"?action.id:action?.url?.includes("youtube.com")?"youtube":null;
  return {...row,actual,passed:actual===row.expected};
});
console.log(JSON.stringify(result));'''
    completed = subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT,
                               input=json.dumps(request), text=True, capture_output=True, check=True)
    parsed = json.loads(completed.stdout)
    payload["models"][name]["command_execution"] = {"passed": sum(row["passed"] for row in parsed), "total": len(parsed), "cases": parsed}

(OUT / "summary.json").write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
lines = [
    "# SimoAI local speech recognition benchmark",
    "",
    "Measured on December 8, 2026, on the owner's RTX 5060 Ti 16 GB, i5-14500 and 32 GB RAM.",
    "",
    "## Method",
    "",
    "The fixed corpus has 40 clips totaling about 296 seconds. It contains 12 human recordings "
    "(six FLEURS examples covering English, French and Arabic, and six LibriSpeech English examples), "
    "10 synthetic English/French app commands, 16 matched Gaussian-noise variants at 10 dB SNR, "
    "and two non-speech controls. Only English and French enter the matched three-model scores. "
    "Arabic is an additional capability check for Cohere. All models receive the same underlying audio.",
    "",
    "Each clip is measured twice after a discarded warmup, one recognizer process at a time. "
    "CUDA synchronization brackets timing. Both Cohere models use BF16, SDPA, greedy decoding, "
    "verbatim mode, a specified language and a 256-token output cap. Kyutai uses SimoAI's existing "
    "BF16 recognizer at 24 kHz, including its eight-frame commit flush. Cohere receives 16 kHz audio. "
    "Resampling, feature processing and decoding are included in the measured transcription path. "
    "File reading and model downloads are excluded.",
    "",
    "Word error rate (WER) is total word edits divided by total reference words, so lower is better. "
    "Scoring normalizes case, accents and punctuation, plus equivalent Chat GPT/ChatGPT and Mr./mister "
    "forms. Raw transcripts remain in the JSON records. Numeral-versus-spelled-number differences "
    "can still count as errors. Final scoring uses the second transcript and reports whether both repeats agree.",
    "",
    "Command success means the actual SimoAI desktop-command parser resolves the transcript to the "
    "intended app/site. The scorer does not launch apps. A missed intent can come from recognition "
    "or from an unsupported phrasing in the existing parser.",
    "",
    "## Accuracy and memory",
    "",
    "| Recognizer | Clean human WER | Noisy human WER | Combined human WER | Commands resolved | Peak model CUDA allocation | Single initialization |",
    "|---|---:|---:|---:|---:|---:|---:|",
]
for name, item in payload["models"].items():
    command = item["command_execution"]
    lines.append(f'| {name} | {item["clean_human_speech"]["wer_percent"]:.2f}% | '
                 f'{item["noisy_human_speech"]["wer_percent"]:.2f}% | '
                 f'{item["human_speech"]["wer_percent"]:.2f}% | {command["passed"]}/{command["total"]} | '
                 f'{item["peak_allocated_gb"]:.2f} GB | {item["load_seconds"]:.2f} s |')
lines.extend([
    "", "GPU allocation counts this recognizer's PyTorch tensors, excluding desktop memory, "
    "CUDA allocator reserve and any separate Ollama process. Initialization is one process-level "
    "observation including recognizer-library/model setup after common imports. Filesystem caches "
    "were warm from installation/download, so these are not repeated cold-boot estimates.",
    "", "## Voice latency and simultaneous chat", "",
    "A streaming recognizer can process speech while the user is still talking. Its total compute "
    "time is therefore different from the wait after speech ends. The primary JSON includes total "
    "processing time and flush timing. Four additional Kyutai samples were paced in real time to "
    "measure the tail after the final audio sample. No microphone endpoint-silence wait, network "
    "round-trip, chat generation or Kokoro synthesis is included in this tail.", "",
    "| Recognizer | Short-clip processing with Qwen3 8B resident | Approximate whole-GPU use | Simple Qwen reply |",
    "|---|---|---:|---:|",
])
for name in datasets:
    filename = OUT / (name + "-with-chat.json")
    if filename.exists():
        shared = json.loads(filename.read_text(encoding="utf-8"))
        elapsed = [row["median_compute_seconds"] * 1000 for row in shared["results"]]
        info = shared["coexistence"]
        lines.append(f'| {name} | {min(elapsed):.0f}-{max(elapsed):.0f} ms across four commands | '
                     f'{info["total_gpu_used_mib"]} MiB | {info["chat_seconds"]:.3f} s |')
lines.extend(["", "The simultaneous-chat check loads Qwen3 8B with a 4096-token context, asks it "
              "to answer two plus two, then measures four short speech clips. This checks basic "
              "co-residency and successful inference, with one small chat request per recognizer. "
              "It does not establish sustained conversation latency. Kyutai's table entry includes "
              "processing distributed through the audio, whereas Cohere starts once a clip is available.", ""])
for name, item in payload["models"].items():
    for row in item["paced_checks"]:
        lines.append(f'- Kyutai real-time tail for {row["id"]}: {row["tail_seconds"]*1000:.0f} ms.')
lines.extend(["", "## Every app-command result", "",
              "| Clip | Expected target | Recognizer | Transcript | Parsed target | Matched |",
              "|---|---|---|---|---|---|"])
for name, item in payload["models"].items():
    for row in item["command_execution"]["cases"]:
        text = row["text"].replace("|", "/").replace("\n", " ")
        lines.append(f'| {row["id"]} | {row["expected"]} | {name} | {text} | '
                     f'{row["actual"]} | {row["passed"]} |')
lines.extend([
    "", "## Limits on interpretation", "",
    "This is a small task-specific local comparison. No audio was recorded from the owner's "
    "microphone, and it does not measure the owner's accent. The natural-language pool is small "
    "and includes publisher-selected FLEURS examples; the LibriSpeech dummy subset is also narrow. "
    "Synthetic speech can mispronounce app names. Gaussian noise is a reproducible stress condition "
    "that differs from room noise. Clean and noisy versions of the same recording are correlated. "
    "A result on a few hundred reference words has considerable uncertainty.",
    "",
    "Explicit language selection was used throughout. Automatic language switching, Moroccan Darija, "
    "live echo cancellation, speech interruption, GPU competition with games, long recordings, CPU-only "
    "performance and per-word timestamp accuracy were outside this test. Arabic clips use their supplied "
    "standard-Arabic references. They provide no evidence about Darija performance.",
    "",
    "## Reproduction and artifacts", "",
    "- fixtures.json contains expected text, audio sources, categories, duration and SHA-256.",
    "- kyutai.json, nano.json and full.json preserve individual transcripts, both repeat times and GPU peaks.",
    "- The corresponding -with-chat.json files contain the simultaneous-chat checks.",
    "- environment.json records the inference-library versions and downloaded Transformers archive hash.",
    "- model-paths.json records the pinned model revisions.",
    "- summary.json contains grouped scores and all parser results.",
    "- scripts/benchmark-asr-fixtures.py, benchmark-asr.py and summarize-asr-benchmark.py reproduce the workflow.",
    "",
    "Public source audio comes from https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano "
    "(tests/samples.json and tests/audio, original reference fields) and "
    "https://huggingface.co/datasets/hf-internal-testing/librispeech_asr_dummy. "
    "Synthetic commands use SimoAI's installed Kokoro voices. Checkpoint downloads are cached "
    "under runtime/asr-benchmark-models. SimoAI's production recognizer remains Kyutai after this benchmark.",
])
(OUT / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
print(json.dumps(payload, ensure_ascii=False, indent=2))
