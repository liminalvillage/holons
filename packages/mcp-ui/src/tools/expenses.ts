// MCP tools wrapping @holons/core/expenses.
//
// Each tool is a thin shim: it parses JSON-encoded args (since core operates
// on plain objects, but MCP tool arguments must be JSON-Schema-typed scalars
// or simple shapes), calls the pure core function, and returns the result.
import { z } from 'zod';
import {
  addParticipant,
  calculateBalance,
  changeSplit,
  coerceSplitWith,
  computeBalances,
  computeCreditMatrix,
  computeUserCurrencyBalance,
  createExpense,
  normalizeCurrency,
  removeParticipant,
  splitAmongAll,
  toggleParticipant,
  type AgentId,
  type CreateExpenseInput,
  type Expense,
  type User,
} from '@holons/core/expenses';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolDeps } from './index.js';

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

function ok(payload: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ success: true, ...payload }, null, 2) }],
  };
}

function fail(error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [{ type: 'text', text: JSON.stringify({ success: false, error: message }, null, 2) }],
    isError: true,
  };
}

function parseJson<T>(raw: string, label: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new Error(
      `Invalid JSON for "${label}": ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function loadExpenses(
  deps: ToolDeps,
  args: { expenses?: string; holon?: string }
): Promise<Expense[]> {
  if (typeof args.expenses === 'string' && args.expenses.length > 0) {
    const parsed = parseJson<unknown>(args.expenses, 'expenses');
    if (!Array.isArray(parsed)) throw new Error('"expenses" must be a JSON array');
    return parsed as Expense[];
  }
  if (typeof args.holon === 'string' && args.holon.length > 0) {
    const h = await deps.getHoloSphere();
    const raw = await h.getAll(args.holon, 'expenses');
    if (Array.isArray(raw)) return raw as Expense[];
    if (raw && typeof raw === 'object') return Object.values(raw) as Expense[];
    return [];
  }
  throw new Error('Provide either "expenses" (JSON array) or "holon"');
}

/**
 * The group an expense with no split is shared by: the ids given, else the
 * holon's users lens, else nobody.
 */
async function loadMembers(
  deps: ToolDeps,
  args: { members?: Array<string | number>; holon?: string }
): Promise<AgentId[]> {
  if (Array.isArray(args.members) && args.members.length > 0) return args.members as AgentId[];
  if (typeof args.holon === 'string' && args.holon.length > 0) {
    const h = await deps.getHoloSphere();
    const raw = await h.getAll(args.holon, 'users');
    const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : [];
    return (list as Array<{ id?: AgentId }>).map((u) => u?.id).filter((id): id is AgentId => id != null);
  }
  return [];
}

export function registerExpensesTools(server: McpServer, deps: ToolDeps): void {
  server.tool(
    'expense_create',
    'Create a normalized expense via @holons/core. Optionally persists via HoloSphere when persist=true.',
    {
      holon: z.string().describe('HoloSphere holon id (used for persistence).'),
      expense: z
        .string()
        .describe('JSON-encoded CreateExpenseInput: { id, amount, currency, description, paidBy, splitWith?, picture?, date? }. splitWith is an explicit list of member ids; omit it for an empty split.'),
      persist: z.boolean().optional().describe('When true, h.put(holon, "expenses", created).'),
    },
    async ({ holon, expense, persist }) => {
      try {
        const input = parseJson<Partial<CreateExpenseInput>>(expense, 'expense');
        const fullInput: CreateExpenseInput = {
          id: input.id ?? Date.now(),
          amount: Number(input.amount),
          currency: String(input.currency ?? ''),
          description: String(input.description ?? ''),
          paidBy: input.paidBy as AgentId,
          splitWith: input.splitWith,
          picture: input.picture ?? null,
          now: (input as any).now ?? (input as any).date,
        };
        const created = createExpense(fullInput);
        if (!created) return fail('createExpense rejected input (non-positive or invalid amount)');
        if (persist) {
          const h = await deps.getHoloSphere();
          await h.put(holon, 'expenses', created);
        }
        return ok({ expense: created, persisted: Boolean(persist) });
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.registerTool(
    'expense_update_split',
    {
      description:
        'Change who shares a SAVED expense and persist it (the Telegram Split / Split All / /add / /remove actions). op "add" puts userId in the split, "remove" takes them out, "toggle" flips them, "all" replaces the split with every member id in the holon\'s users lens. userId defaults to the acting member (add/remove/toggle). Only splitWith changes; amount, payer, created and every other field are kept. An empty split means the whole group shares it. Returns the saved expense. Wraps @holons/core/expenses changeSplit.',
      inputSchema: {
        holon: z.string().describe('Holon id.'),
        id: z.union([z.string(), z.number()]).describe('Expense id.'),
        op: z.enum(['add', 'remove', 'toggle', 'all']).describe('add | remove | toggle a member, or all = every member of the holon.'),
        userId: z
          .union([z.string(), z.number()])
          .optional()
          .describe('Member id to add/remove/toggle; defaults to the acting member. Ignored for op "all".'),
      },
    },
    async ({ holon, id, op, userId }) => {
      try {
        const h = await deps.getHoloSphere();
        const current = (await h.get(holon, 'expenses', String(id))) as Expense | null;
        if (!current) return fail(`Expense "${id}" not found`);
        let next: Expense;
        if (op === 'all') {
          const members = await loadMembers(deps, { holon });
          if (members.length === 0) return fail('The holon has no members in its users lens to split among.');
          next = changeSplit(current, { op, members });
        } else {
          const who = (userId ?? deps.resolveActor().id) as AgentId;
          next = changeSplit(current, { op, userId: who });
        }
        await h.put(holon, 'expenses', next);
        return ok({ expense: next });
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.tool(
    'expenses_create_batch',
    'Create multiple normalized expenses in one call via @holons/core. Accepts a JSON-encoded array of CreateExpenseInput; entries with a non-positive or invalid amount are reported in `rejected` and skipped (best-effort, not atomic). Optionally persists each via HoloSphere when persist=true.',
    {
      holon: z
        .string()
        .describe('Holon id (persistence target).'),
      expenses: z
        .string()
        .describe(
          'JSON-encoded array of CreateExpenseInput: [{ id?, amount, currency, description, paidBy, splitWith?, picture?, date? }].'
        ),
      persist: z
        .boolean()
        .optional()
        .describe('When true, h.put(holon, "expenses", created) for each created expense.'),
    },
    async ({ holon, expenses, persist }) => {
      try {
        const arr = parseJson<Array<Partial<CreateExpenseInput>>>(expenses, 'expenses');
        if (!Array.isArray(arr)) throw new Error('"expenses" must be a JSON array');
        if (arr.length === 0) throw new Error('"expenses" is empty');

        const h = persist ? await deps.getHoloSphere() : null;
        const created: Expense[] = [];
        const rejected: Array<{ index: number; reason: string }> = [];
        let persisted = 0;

        for (let i = 0; i < arr.length; i++) {
          const input = arr[i] ?? {};
          const fullInput: CreateExpenseInput = {
            // Stagger default ids by index so a same-millisecond batch can't collide.
            id: input.id ?? Date.now() + i,
            amount: Number(input.amount),
            currency: String(input.currency ?? ''),
            description: String(input.description ?? ''),
            paidBy: input.paidBy as AgentId,
            splitWith: input.splitWith,
            picture: input.picture ?? null,
            now: (input as any).now ?? (input as any).date,
          };
          const exp = createExpense(fullInput);
          if (!exp) {
            rejected.push({ index: i, reason: 'non-positive or invalid amount' });
            continue;
          }
          created.push(exp);
          if (h) {
            await h.put(holon, 'expenses', exp);
            persisted++;
          }
        }

        return ok({
          created,
          count: created.length,
          rejected,
          persisted,
        });
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.tool(
    'expense_balance',
    'Compute the net balance for one user in one currency. Provide either "expenses" (JSON) or "holon" (fetch via HoloSphere).',
    {
      expenses: z.string().optional().describe('JSON array of Expense objects.'),
      holon: z.string().optional().describe('Holon id to fetch expenses from when "expenses" is omitted.'),
      userId: z.union([z.string(), z.number()]).describe('User whose net balance to compute.'),
      currency: z.string().describe('Currency code (will be normalized by core).'),
      members: z
        .array(z.union([z.string(), z.number()]))
        .optional()
        .describe('Everyone in the group; an expense with no split is shared by all of them. Defaults to the holon\'s users when "holon" is given.'),
    },
    async ({ expenses, holon, userId, currency, members }) => {
      try {
        const list = await loadExpenses(deps, { expenses, holon });
        const roster = await loadMembers(deps, { members, holon });
        const net = calculateBalance(list, userId as AgentId, currency, roster);
        return ok({ userId, currency, net, expenseCount: list.length });
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.tool(
    'expense_credit_matrix',
    'Build the NxN credit matrix for a given currency over a set of expenses and users.',
    {
      expenses: z.string().optional().describe('JSON array of Expense objects.'),
      holon: z.string().optional().describe('Holon id to fetch expenses from when "expenses" is omitted.'),
      users: z.string().describe('JSON array of User objects ({ id, username?, first_name?, last_name? }).'),
      currency: z.string().describe('Currency code (normalized internally).'),
      allowedCurrencies: z
        .string()
        .optional()
        .describe('Optional JSON array of currency codes to gate the computation.'),
    },
    async ({ expenses, holon, users, currency, allowedCurrencies }) => {
      try {
        const list = await loadExpenses(deps, { expenses, holon });
        const userArr = parseJson<User[]>(users, 'users');
        const allowed = allowedCurrencies
          ? parseJson<string[]>(allowedCurrencies, 'allowedCurrencies')
          : [];
        const result = computeCreditMatrix(list, userArr, currency, allowed);
        return ok({ ...result, currency, expenseCount: list.length });
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.tool(
    'expense_split_among_all',
    'Return a new Expense whose splitWith is replaced with the provided member ids.',
    {
      expense: z.string().describe('JSON-encoded Expense.'),
      members: z.string().describe('JSON-encoded array of member ids (string|number).'),
    },
    async ({ expense, members }) => {
      try {
        const exp = parseJson<Expense>(expense, 'expense');
        const memberIds = parseJson<AgentId[]>(members, 'members');
        const next = splitAmongAll(exp, memberIds);
        return ok({ expense: next });
      } catch (err) {
        return fail(err);
      }
    }
  );

  // `amount` is accepted for forward-compat but ignored: core splits evenly.
  server.tool(
    'expense_add_participant',
    'Add a user to an expense splitWith (no-op if already present).',
    {
      expense: z.string().describe('JSON-encoded Expense.'),
      userId: z.union([z.string(), z.number()]).describe('User id to add.'),
      amount: z
        .number()
        .optional()
        .describe('Ignored by core (even split); accepted for forward compatibility.'),
    },
    async ({ expense, userId }) => {
      try {
        const exp = parseJson<Expense>(expense, 'expense');
        const next = addParticipant(exp, userId as AgentId);
        return ok({ expense: next });
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.tool(
    'expense_toggle_participant',
    'Toggle a user in/out of an expense splitWith. Removing the last participant leaves the split empty.',
    {
      expense: z.string().describe('JSON-encoded Expense.'),
      userId: z.union([z.string(), z.number()]).describe('User id to toggle.'),
    },
    async ({ expense, userId }) => {
      try {
        const exp = parseJson<Expense>(expense, 'expense');
        const next = toggleParticipant(exp, userId as AgentId);
        return ok({ expense: next });
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.registerTool(
    'expense_remove_participant',
    {
      description:
        'Remove a user from an expense splitWith. Returns a new Expense (no-op if the user was not present).',
      inputSchema: {
        expense: z.string().describe('JSON-encoded Expense.'),
        userId: z.union([z.string(), z.number()]).describe('User id to remove.'),
      },
    },
    async ({ expense, userId }) => {
      try {
        const exp = parseJson<Expense>(expense, 'expense');
        const next = removeParticipant(exp, userId as AgentId);
        return ok({ expense: next });
      } catch (err) {
        return fail(err);
      }
    }
  );

  // Core's computeBalances takes User[]; this tool accepts plain userIds and
  // synthesizes a minimal User[] so callers without a populated roster can
  // still compute net positions for an arbitrary id set.
  server.registerTool(
    'expense_compute_balances',
    {
      description:
        'Compute per-user net balances + credit matrix for a currency, given a list of user ids.',
      inputSchema: {
        expenses: z.string().describe('JSON array of Expense objects.'),
        userIds: z
          .array(z.union([z.string(), z.number()]))
          .describe('User ids participating in the calculation.'),
        currency: z
          .string()
          .optional()
          .describe('Currency code (normalized internally). Defaults to empty (zeroed result).'),
      },
    },
    async ({ expenses, userIds, currency }) => {
      try {
        const list = parseJson<Expense[]>(expenses, 'expenses');
        if (!Array.isArray(list)) throw new Error('"expenses" must be a JSON array');
        const users: User[] = (userIds ?? []).map((id) => ({ id: id as AgentId }));
        const result = computeBalances(list, users, currency ?? '');
        return ok({ ...result, currency: currency ?? '', expenseCount: list.length });
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.registerTool(
    'expense_user_currency_balance',
    {
      description:
        'Net balance for a single user in one currency. Positive = user is owed; negative = user owes.',
      inputSchema: {
        expenses: z.string().describe('JSON array of Expense objects.'),
        userId: z.union([z.string(), z.number()]).describe('User to score.'),
        currency: z.string().describe('Currency code (normalized internally).'),
        members: z
          .array(z.union([z.string(), z.number()]))
          .optional()
          .describe('Everyone in the group; an expense with no split is shared by all of them.'),
      },
    },
    async ({ expenses, userId, currency, members }) => {
      try {
        const list = parseJson<Expense[]>(expenses, 'expenses');
        if (!Array.isArray(list)) throw new Error('"expenses" must be a JSON array');
        const net = computeUserCurrencyBalance(list, userId as AgentId, currency, (members ?? []) as AgentId[]);
        return ok({ userId, currency, net, expenseCount: list.length });
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.registerTool(
    'expense_normalize_currency',
    {
      description:
        'Normalize a currency code the same way @holons/core does (lowercase, drop trailing s, strip non-letters).',
      inputSchema: {
        input: z.string().describe('Raw currency string.'),
      },
    },
    async ({ input }) => {
      try {
        return ok({ input, normalized: normalizeCurrency(input) });
      } catch (err) {
        return fail(err);
      }
    }
  );

  server.registerTool(
    'expense_coerce_split_with',
    {
      description:
        'Coerce a legacy splitWith value (scalar / JSON-encoded / array) into an AgentId[] using core rules.',
      inputSchema: {
        value: z
          .string()
          .describe('JSON-encoded legacy splitWith value (string|number|array|null).'),
      },
    },
    async ({ value }) => {
      try {
        // Allow a bare scalar JSON token ("123" or 123) or an array. If JSON
        // parsing fails, fall back to the raw string.
        let parsed: unknown;
        try {
          parsed = JSON.parse(value);
        } catch {
          parsed = value;
        }
        const coerced = coerceSplitWith(parsed);
        return ok({ value: parsed, splitWith: coerced });
      } catch (err) {
        return fail(err);
      }
    }
  );
}
