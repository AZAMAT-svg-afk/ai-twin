# @twin/core

Platform-independent TypeScript domain logic shared by the Expo client and API. The source has no Node imports; only tests use `node:test`. Run `npm run test -w @twin/core` and `npm run typecheck -w @twin/core` from the repository root.

## Evidence and consent

`filterMemories` selects the newest version of each entity ID, including inactive tombstones, then excludes inactive records and categories the user disabled. Turning memory off returns no evidence. Retrieval, questions, coverage, replies, predictions, and insights use this filter. Pass privacy as the third argument to `buildInsights`; its two-argument form assumes the caller already filtered the list.

Retrieval uses current text, token matching, a small explicit RU/EN equivalence dictionary, confidence, recency relative to the available corpus, importance tags, and bounded token frequency. Tags alone do not establish relevance. Empty-query retrieval is available for an explicit memory inventory; an unrelated query returns no records. Historical version text is not retrieved.

Local replies quote records and label inferences. The local predictor matches explicit first-person preferences to supplied options. It abstains for inadequate evidence, ambiguous matches, conflicting positive/negative statements, arbitrary quoted or third-party claims, and hypotheses. It is deliberately conservative and is not a general language model. Negation is recognized as whole tokens, so `Мне` does not accidentally count as `не`. Its confidence is a bounded heuristic, not an empirically calibrated probability.

An actual outcome can update the next prediction for the same situation. This requires the API's unchanged `decisions` fact, `observed-choice` tag, exact outcome source, and unambiguous RU/EN outcome envelope. Source and tags must be trusted application metadata; the manual-memory endpoint does not accept them. The situation and chosen option must match after casing, Unicode, and whitespace normalization; punctuation, numbers and word order remain meaningful. An observed outcome takes priority over generic preferences, but is never generalized to another situation. Conflicting outcomes or an unavailable historical choice cause abstention. Feedback is quoted as part of the source and never parsed as a preference. Editing, rejecting, deleting, or disabling the fact removes this influence. Nested quotation delimiters and multiline outcome fields are intentionally unsupported; a structured provenance field would be needed to handle them without ambiguity. Outcome-based confidence is the fixed, explicitly labeled heuristic `0.62`; repetition does not increase it.

## Metrics

- Category coverage: `round(min(1, sum(confidence × kindWeight) / 5) × 100)`, where fact weight is `1`, inference weight is `0.35`, and confidence is clamped to `[0,1]`. Duplicate normalized text and duplicate structured question sources count once.
- Understanding: rounded arithmetic mean of all eight category percentages. Disabled categories contribute zero; changing privacy cannot inflate this measure. This is coverage of stored statements, not a psychological assessment.
- Accuracy: correct committed choices divided by resolved, non-abstaining, distinct predictions. Choices and outcome chronology are validated; the stored `outcome.correct` flag is not trusted. No observations produces `null`.
- Brier score: mean `(confidence − isCorrect)²` for the binary event “the committed choice is correct.” This is not a multiclass probability-distribution score; invalid confidence values are excluded. Lower is better; no valid observations produces `null`.

Deleting evidence does not erase an already recorded prediction error from aggregate accuracy. These aggregates include no memory or feedback text.

## Questions and insights

Sixteen RU/EN questions span eight categories. Selection ranks unanswered eligible questions by information gain, category gap, relevance, confidence impact, and sensitivity. A contextual follow-up is eligible only after its specific option was chosen and its exact self-report remains an active fact. Editing or forgetting that fact removes the contextual premise.

Insights quote current records, explicitly label hypotheses, identify recorded edits without asserting a personality change, and flag direct positive/negative wording as a possible context difference. They do not infer personality traits, diagnoses, or unstated preferences.
