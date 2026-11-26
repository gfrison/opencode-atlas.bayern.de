import { assessWaterRisk } from "./flood_risk_bayern.mjs";

let toolFn;
try {
  const pkg = await import("@opencode-ai/plugin");
  toolFn = pkg.tool;
} catch {
  // Fallback schema/tool builder for standalone unit tests when @opencode-ai/plugin isn't installed
  const makeSchema = () => {
    const chain = {
      min() {
        return chain;
      },
      describe() {
        return chain;
      },
    };
    return chain;
  };
  toolFn = (def) => def;
  toolFn.schema = {
    string: makeSchema,
  };
}

export const BayernWaterRiskPlugin = async () => {
  return {
    tool: {
      bayern_water_risk: toolFn({
        description:
          "Assess Bavarian flood and wassersensibler Bereich risk for a street address and return a normalized score from 0.0 to 1.0.",
        args: {
          address: toolFn.schema
            .string()
            .min(3)
            .describe("Bavarian street address, e.g. 'Lena-Christ-Straße 14, 82291 Mammendorf'"),
        },
        async execute(args) {
          const result = await assessWaterRisk(args.address);
          return JSON.stringify(result, null, 2);
        },
      }),
    },
  };
};

export default BayernWaterRiskPlugin;
