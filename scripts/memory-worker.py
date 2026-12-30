"""Offline, CPU-only Qwen embedding and reranking worker. JSON lines on stdio."""
import json
import os
import sys
from pathlib import Path

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
import torch
from transformers import AutoModel, AutoModelForCausalLM, AutoTokenizer

torch.set_num_threads(4)
ROOT = Path(__file__).resolve().parents[1] / "runtime" / "memory-models"
embedding = ranker = embed_tokens = rank_tokens = None


def embed(texts):
    global embedding, embed_tokens
    if embedding is None:
        embed_tokens = AutoTokenizer.from_pretrained(ROOT / "embedding", padding_side="left", local_files_only=True)
        embedding = AutoModel.from_pretrained(ROOT / "embedding", torch_dtype=torch.float32, local_files_only=True).eval()
    batch = embed_tokens(texts, padding=True, truncation=True, max_length=2048, return_tensors="pt")
    with torch.inference_mode():
        hidden = embedding(**batch).last_hidden_state[:, -1]
        return torch.nn.functional.normalize(hidden, p=2, dim=1).tolist()


def rerank(query, documents):
    global ranker, rank_tokens
    if ranker is None:
        rank_tokens = AutoTokenizer.from_pretrained(ROOT / "reranker", padding_side="left", local_files_only=True)
        ranker = AutoModelForCausalLM.from_pretrained(ROOT / "reranker", torch_dtype=torch.float32, local_files_only=True).eval()
    prefix = "<|im_start|>system\nJudge whether the Document meets the requirements based on the Query and the Instruct provided. Note that the answer can only be \"yes\" or \"no\".<|im_end|>\n<|im_start|>user\n"
    suffix = "<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"
    start = rank_tokens.encode(prefix, add_special_tokens=False)
    end = rank_tokens.encode(suffix, add_special_tokens=False)
    scores = []
    for offset in range(0, len(documents), 2):
        rows = []
        for doc in documents[offset:offset + 2]:
            text = f"<Instruct>: Retrieve relevant personal memories or conversation excerpts that help answer the user's query.\n<Query>: {query}\n<Document>: {doc}"
            tokens = rank_tokens.encode(text, add_special_tokens=False, truncation=True, max_length=2048-len(start)-len(end))
            rows.append({"input_ids": start + tokens + end})
        batch = rank_tokens.pad(rows, padding=True, return_tensors="pt")
        with torch.inference_mode():
            logits = ranker(**batch).logits[:, -1, :]
            pair = logits[:, [rank_tokens.convert_tokens_to_ids("no"), rank_tokens.convert_tokens_to_ids("yes")]]
            scores.extend(pair.softmax(dim=-1)[:, 1].tolist())
    return scores


for line in sys.stdin:
    request = {}
    try:
        request = json.loads(line)
        result = embed(request["texts"]) if request["action"] == "embed" else rerank(request["query"], request["documents"])
        print(json.dumps({"id": request["id"], "result": result}), flush=True)
    except Exception as error:
        print(json.dumps({"id": request.get("id"), "error": str(error)}), flush=True)
