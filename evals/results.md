# RAG evaluation — 2026-12-20 00:14 (embedder: fastembed:BAAI/bge-small-en-v1.5, reranker: fastembed-rerank:Xenova/ms-marco-MiniLM-L-6-v2, chunks: 145)

## Main results

| mode | R@1 | R@3 | R@5 | R@10 | MRR@10 | ms/query |
|---|---|---|---|---|---|---|
| vector | 0.900 | 1.000 | 1.000 | 1.000 | 0.942 | 10.3 |
| bm25 | 0.850 | 0.950 | 0.975 | 0.975 | 0.902 | 2.1 |
| hybrid | 0.950 | 1.000 | 1.000 | 1.000 | 0.975 | 11.6 |
| hybrid+rerank | 0.950 | 1.000 | 1.000 | 1.000 | 0.971 | 1202.4 |

## Recall@5 by question type

| mode | factual | conceptual | keyword |
|---|---|---|---|
| vector | 1.000 | 1.000 | 1.000 |
| bm25 | 1.000 | 0.950 | 1.000 |
| hybrid | 1.000 | 1.000 | 1.000 |
| hybrid+rerank | 1.000 | 1.000 | 1.000 |

## Refusal threshold (hybrid+rerank top-1 score)

| group | min | median | max |
|---|---|---|---|
| answerable | -3.0969 | 2.8243 | 7.9454 |
| unanswerable | -11.2383 | -10.7803 | -8.3448 |

Choose a refusal threshold between the two medians so answerable questions are answered and off-topic ones are refused.

## Misses (best mode: hybrid)

No misses — every question had a relevant hit in the top 10.

unanswerable questions evaluated: 5