// The model that drives the agent. Anthropic's Messages API by default; anything with the same
// shape (a scripted model in the tests) can stand in. Every request body is kept, since a leak can
// travel in what goes to the model rather than in what a tool answers.

export type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

export interface Message {
  role: "user" | "assistant";
  content: string | Block[];
}

export interface ToolSpec {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface Turn {
  content: Block[];
  stop: string;
  /** Dollars this call cost, by the prices the bench was given. */
  cost: number;
}

export interface Model {
  readonly name: string;
  turn(system: string, messages: Message[], tools: ToolSpec[]): Promise<Turn>;
  /** Every request as sent (without the key), for the leak check. */
  readonly sent: string[];
}

export interface Prices {
  /** Dollars per million input tokens, and per million output tokens. */
  input: number;
  output: number;
}

export class SpendCapReached extends Error {}

/** Anthropic's Messages API over fetch. The key comes from the environment and is never kept. */
export class AnthropicModel implements Model {
  readonly sent: string[] = [];
  spent = 0;
  readonly name: string;
  private readonly key: string;
  private readonly prices: Prices;
  private readonly capDollars: number;
  private readonly maxTokens: number;

  constructor(name: string, key: string, prices: Prices, capDollars: number, maxTokens = 2048) {
    const ok = (n: number) => Number.isFinite(n) && n > 0;
    // A price or cap that is not a number would make the spend NaN and the cap never trip.
    if (!ok(prices.input) || !ok(prices.output))
      throw new Error("Give both prices as positive numbers of dollars per million tokens.");
    if (!ok(capDollars) || capDollars > 50)
      throw new Error("Give a spending cap of more than $0 and at most $50.");
    this.name = name;
    this.key = key;
    this.prices = prices;
    this.capDollars = capDollars;
    this.maxTokens = maxTokens;
  }

  async turn(system: string, messages: Message[], tools: ToolSpec[]): Promise<Turn> {
    if (this.spent >= this.capDollars)
      throw new SpendCapReached(`The spending cap of $${this.capDollars} is reached.`);
    const body = JSON.stringify({
      model: this.name,
      max_tokens: this.maxTokens,
      system,
      messages,
      tools,
    });
    this.sent.push(body);
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.key,
        "anthropic-version": "2023-06-01",
      },
      body,
    });
    const json = (await res.json()) as {
      content?: Block[];
      stop_reason?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
      error?: { message?: string };
    };
    if (!res.ok) throw new Error(`Model error ${res.status}: ${json.error?.message ?? ""}`);
    const u = json.usage ?? {};
    const cost =
      ((u.input_tokens ?? 0) * this.prices.input + (u.output_tokens ?? 0) * this.prices.output) /
      1e6;
    this.spent += cost;
    return { content: json.content ?? [], stop: json.stop_reason ?? "", cost };
  }
}
