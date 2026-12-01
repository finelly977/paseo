import { z } from "zod";
import type { AgentPermissionResponse } from "../agent-sdk-types.js";

const choiceSchema = z.object({
  const: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
});
const choicesSchema = z.object({
  enum: z.array(z.string()).optional(),
  enumNames: z.array(z.string()).optional(),
  oneOf: z.array(choiceSchema).optional(),
  anyOf: z.array(choiceSchema).optional(),
});
const propertySchema = choicesSchema.extend({
  type: z.enum(["string", "array", "boolean"]),
  title: z.string().optional(),
  description: z.string().optional(),
  items: choicesSchema.optional(),
  default: z.union([z.string(), z.array(z.string()), z.boolean()]).optional(),
});
const formSchema = z.object({
  mode: z.literal("form"),
  message: z.string().optional(),
  requestedSchema: z.object({
    properties: z.record(z.string(), propertySchema),
    required: z.array(z.string()).optional(),
  }),
});
const answerSchema = z.object({
  answers: z.record(z.string(), z.string()).optional(),
  structuredAnswers: z
    .array(
      z.object({
        index: z.number().int().nonnegative(),
        selectedLabels: z.array(z.string()).optional(),
        otherText: z.string().optional(),
      }),
    )
    .optional(),
});
interface Choice {
  value: string;
  label: string;
  description?: string;
}
function readAnswer(
  input: z.infer<typeof answerSchema>,
  index: number,
  card: { header: string; question: string; multiSelect: boolean },
  options: Choice[],
) {
  const structured = input.structuredAnswers?.find((a) => a.index === index);
  if (structured)
    return { labels: structured.selectedLabels ?? [], custom: structured.otherText?.trim() };
  const legacy = input.answers?.[card.header] ?? input.answers?.[card.question];
  if (!legacy) return { labels: [] };
  const choices = new Set(options.map((o) => o.label));
  if (choices.has(legacy)) return { labels: [legacy] };
  const split = legacy.split(/,\s*/u);
  if (card.multiSelect && split.every((label) => choices.has(label))) return { labels: split };
  return { labels: [], custom: legacy };
}

function choicesFor(field: z.infer<typeof propertySchema>): Choice[] {
  if (field.type === "boolean")
    return [
      { value: "true", label: "Yes" },
      { value: "false", label: "No" },
    ];
  const source = field.type === "array" ? field.items : field;
  const titled = source?.oneOf ?? source?.anyOf;
  const options = titled
    ? titled.map((opt) => ({
        value: opt.const,
        label: opt.title ?? opt.const,
        description: opt.description,
      }))
    : (source?.enum ?? []).map((value, i) => ({ value, label: source?.enumNames?.[i] ?? value }));
  if (field.type === "array" && !options.length) throw new Error("多选提问缺少选项");
  return options.map((opt) =>
    options.some((other) => other !== opt && other.label === opt.label)
      ? Object.assign({}, opt, { label: `${opt.label}（${opt.value}）` })
      : opt,
  );
}

export function parseElicitationForm(params: Record<string, unknown>, allowCustomChoice = true) {
  const {
    message,
    requestedSchema: { properties, required },
  } = formSchema.parse(params);
  const fields = Object.entries(properties).map(([key, schema]) => ({
    key,
    schema,
    options: choicesFor(schema),
  }));
  const pairs = new Map<string, string>();
  for (const { key, options } of fields) {
    if (!options.length) continue;
    const otherField = fields.find(
      (f) =>
        f.schema.type === "string" &&
        !f.options.length &&
        [key + "__other", key + "_other", key + "_custom"].includes(f.key),
    );
    if (otherField) {
      pairs.set(key, otherField.key);
      continue;
    }
    // 有些表单把 other 文本框命名为 other 或 otherText；仅在能唯一归属时配对。
    if (options.some((o) => o.value === "other")) {
      const unmatched = fields.filter((f) => f.options.some((o) => o.value === "other"));
      const custom = fields.filter(
        (f) =>
          f.schema.type === "string" &&
          !f.options.length &&
          /^(other|otherText|other_text|custom)$/iu.test(f.key),
      );
      if (unmatched.length === 1 && custom.length === 1) pairs.set(key, custom[0].key);
    }
  }
  const paired = new Set(pairs.values());
  const headers = new Set<string>();
  const generic = /^The agent has (?:a question|\d+ questions)\.$/u;
  const questions = fields
    .filter((f) => !paired.has(f.key))
    .map(({ key, schema, options }, index) => {
      const otherKey = pairs.get(key);
      const other = allowCustomChoice && options.find((o) => o.value.toLowerCase() === "other");
      const title = schema.title?.trim();
      const body = schema.description?.trim() || title || key;
      const question =
        message && !generic.test(message.trim()) && body !== message ? message + "\n" + body : body;
      let header = title && title.length <= 32 && !headers.has(title) ? title : `问题 ${index + 1}`;
      while (headers.has(header)) header += "·";
      headers.add(header);
      const defaults = new Set(
        [schema.default]
          .flat()
          .filter((value) => value !== undefined)
          .map(String),
      );
      const visible = options.filter((o) => o !== other);
      const card = {
        header,
        question,
        multiSelect: schema.type === "array",
        allowOther: !!otherKey || !!other || !options.length,
        allowEmpty: !required?.includes(key),
        options: visible.map((o) => ({
          label: o.label,
          description: defaults.has(o.value)
            ? ["推荐", o.description].filter(Boolean).join(" · ")
            : o.description,
          recommended: defaults.has(o.value),
        })),
        default: schema.default,
      };
      return { card, key, schema, options: visible, other, otherKey };
    });
  if (!questions.length) throw new Error("提问表单没有问题");
  return {
    questions: questions.map((q) => q.card),
    answer(response: AgentPermissionResponse) {
      if (response.behavior === "deny") return { action: "cancel" } as const;
      const { answers, structuredAnswers } = answerSchema.parse(response.updatedInput);
      const content: Record<string, string | string[] | boolean> = Object.create(null);
      for (const [i, { card, key, schema, options, other, otherKey }] of questions.entries()) {
        const { labels, custom } = readAnswer({ answers, structuredAnswers }, i, card, options);
        const values = labels.map((l) => {
          const option = options.find((o) => o.label === l);
          if (!option) throw new Error(`问题「${card.header}」的答案不是可用选项：${l}`);
          return option.value;
        });
        if (custom) {
          if (!card.allowOther) throw new Error(`问题「${card.header}」不接受自定义回答`);
          if (otherKey) {
            content[otherKey] = custom;
            if (other) values.push(other.value);
          } else values.push(custom);
        }
        if (!values.length) {
          if (card.allowEmpty || (custom && otherKey)) continue;
          throw new Error(`请回答问题「${card.header}」`);
        }
        if (!card.multiSelect && values.length !== 1)
          throw new Error(`问题「${card.header}」仅允许一个答案`);
        if (card.multiSelect) content[key] = values;
        else content[key] = schema.type === "boolean" ? values[0] === "true" : values[0];
      }
      return { action: "accept", content } as const;
    },
  };
}
