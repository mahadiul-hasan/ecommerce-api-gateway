import {
  GraphQLError,
  Kind,
  visit,
  type ASTNode,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type ValidationContext,
  type ValidationRule,
} from "graphql";

// GraphQL abuse limits as real validation rules (run before execution):
//  1. Depth limit (default 7): blocks deeply nested query bombs.
//  2. Complexity limit: every field costs 1; a list field multiplies its
//     subtree by the requested page size (first/limit), so
//     products(first:50){ variants { ... } } is priced honestly.
//  3. Pagination cap: first/limit above maxPageSize (default 50) is
//     rejected outright, never silently honored.
// Variable values are not known at validation time, so a variable page
// size is charged at the maximum - conservative by design.

export interface LimitOptions {
  maxDepth: number;
  maxComplexity: number;
  maxPageSize: number;
}

const PAGINATION_ARGS = new Set(["first", "limit"]);

function pageSizeOf(field: FieldNode, maxPageSize: number): number | null {
  for (const arg of field.arguments ?? []) {
    if (!PAGINATION_ARGS.has(arg.name.value)) continue;
    if (arg.value.kind === Kind.INT) return Number(arg.value.value);
    return maxPageSize; // variable: assume worst case
  }
  return null;
}

export function createLimitRules(opts: LimitOptions): ValidationRule[] {
  return [
    // --- Pagination cap -------------------------------------------------
    (context: ValidationContext) => ({
      Field(node: FieldNode) {
        const size = pageSizeOf(node, opts.maxPageSize);
        if (size !== null && size > opts.maxPageSize) {
          context.reportError(
            new GraphQLError(
              `Pagination limit exceeded: max ${opts.maxPageSize} items per page`,
              { nodes: [node], extensions: { code: "PAGINATION_LIMIT_EXCEEDED" } },
            ),
          );
        }
        if (size !== null && size < 0) {
          context.reportError(
            new GraphQLError("Pagination size must not be negative", {
              nodes: [node],
              extensions: { code: "BAD_USER_INPUT" },
            }),
          );
        }
      },
    }),

    // --- Depth + complexity --------------------------------------------
    (context: ValidationContext) => {
      const fragments = new Map<string, FragmentDefinitionNode>();
      const document = context.getDocument();
      for (const def of document.definitions) {
        if (def.kind === Kind.FRAGMENT_DEFINITION) fragments.set(def.name.value, def);
      }

      function walk(
        node: ASTNode,
        depth: number,
        multiplier: number,
        seenFragments: ReadonlySet<string>,
      ): number {
        // Returns complexity of this subtree.
        if (depth > opts.maxDepth) {
          context.reportError(
            new GraphQLError(
              `Query depth ${depth} exceeds maximum depth ${opts.maxDepth}`,
              { nodes: [node], extensions: { code: "QUERY_TOO_DEEP" } },
            ),
          );
          return 0;
        }
        let cost = 0;
        visit(node, {
          Field(field, _key, _parent, _path, ancestors) {
            // Only direct children here; recursion handles nesting so the
            // multiplier/depth bookkeeping stays exact.
            if (ancestors.length > 1 && ancestors[ancestors.length - 2] !== node) {
              return false;
            }
            const size = pageSizeOf(field, opts.maxPageSize);
            const childMultiplier = size === null ? multiplier : multiplier * Math.max(size, 1);
            cost += multiplier; // this field itself
            if (field.selectionSet) {
              cost += walk(field.selectionSet, depth + 1, childMultiplier, seenFragments);
            }
            return false; // do not descend twice
          },
          FragmentSpread(spread) {
            if (seenFragments.has(spread.name.value)) return false;
            const frag = fragments.get(spread.name.value);
            if (frag) {
              cost += walk(
                frag.selectionSet,
                depth,
                multiplier,
                new Set([...seenFragments, spread.name.value]),
              );
            }
            return false;
          },
          InlineFragment(inline) {
            cost += walk(inline.selectionSet, depth, multiplier, seenFragments);
            return false;
          },
        });
        return cost;
      }

      return {
        OperationDefinition(node: DocumentNode["definitions"][number]) {
          if (node.kind !== Kind.OPERATION_DEFINITION || !node.selectionSet) return;
          const complexity = walk(node.selectionSet, 1, 1, new Set());
          if (complexity > opts.maxComplexity) {
            context.reportError(
              new GraphQLError(
                `Query complexity ${complexity} exceeds maximum ${opts.maxComplexity}`,
                { nodes: [node], extensions: { code: "QUERY_TOO_COMPLEX" } },
              ),
            );
          }
        },
      };
    },
  ];
}

/** Clamp helper for resolvers (defense in depth behind the validation rule). */
export function clampPageSize(requested: number | null | undefined, maxPageSize: number): number {
  if (requested == null) return Math.min(20, maxPageSize);
  return Math.max(1, Math.min(requested, maxPageSize));
}
