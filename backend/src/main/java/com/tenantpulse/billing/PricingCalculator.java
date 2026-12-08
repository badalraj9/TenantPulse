package com.tenantpulse.billing;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;
import org.springframework.stereotype.Component;

@Component
public class PricingCalculator {

    public record Result(long baseMinor, long usageMinor, long totalMinor) {
    }

    public static class InvalidPricingException extends RuntimeException {
        public InvalidPricingException(String message) {
            super(message);
        }
    }

    public Result calculate(String model, JsonNode config, long quantity) {
        if (model == null || config == null || !config.isObject()) {
            throw new InvalidPricingException("model and pricing config are required");
        }
        if (quantity < 0) {
            throw new InvalidPricingException("quantity must be non-negative");
        }
        return switch (model) {
            case "FLAT" -> flat(config);
            case "TIERED" -> tiered(config, quantity);
            case "GRADUATED" -> graduated(config, quantity);
            case "OVERAGE" -> overage(config, quantity);
            default -> throw new InvalidPricingException("unsupported pricing model: " + model);
        };
    }

    private Result flat(JsonNode config) {
        long base = minor(config, "base_minor", 0L);
        return new Result(base, 0L, base);
    }

    /** Volume pricing: the entire quantity is charged at the matched bracket's unit price. */
    private Result tiered(JsonNode config, long quantity) {
        List<Tier> tiers = tiers(config);
        if (quantity == 0) {
            return new Result(0L, 0L, 0L);
        }
        for (Tier tier : tiers) {
            if (tier.unbounded() || quantity <= tier.upToQty()) {
                long usage = Math.multiplyExact(quantity, tier.unitMinor());
                return new Result(0L, usage, usage);
            }
        }
        throw new InvalidPricingException("no tier covers the requested quantity");
    }

    /** Graduated pricing: each marginal slice is charged at its own tier's unit price. */
    private Result graduated(JsonNode config, long quantity) {
        List<Tier> tiers = tiers(config);
        long lower = 0L;
        long total = 0L;
        boolean unbounded = false;
        for (Tier tier : tiers) {
            long upper = tier.unbounded() ? Long.MAX_VALUE : tier.upToQty();
            if (quantity <= lower) {
                break;
            }
            long slice = Math.min(quantity, upper) - lower;
            if (slice > 0) {
                total = Math.addExact(total, Math.multiplyExact(slice, tier.unitMinor()));
            }
            lower = upper;
            if (tier.unbounded()) {
                unbounded = true;
                break;
            }
        }
        if (quantity > lower && !unbounded) {
            throw new InvalidPricingException("no unbounded top tier covers the requested quantity");
        }
        return new Result(0L, total, total);
    }

    private Result overage(JsonNode config, long quantity) {
        long base = minor(config, "base_minor", 0L);
        long included = requiredMinor(config, "included_qty");
        long unit = requiredMinor(config, "overage_unit_minor");
        long billable = Math.max(0L, quantity - included);
        long usage = Math.multiplyExact(billable, unit);
        return new Result(base, usage, Math.addExact(base, usage));
    }

    private static long minor(JsonNode config, String field, long defaultValue) {
        JsonNode node = config.get(field);
        if (node == null || node.isNull()) {
            return defaultValue;
        }
        return readNonNegative(node, field);
    }

    private static long requiredMinor(JsonNode node, String field) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull()) {
            throw new InvalidPricingException(field + " is required");
        }
        return readNonNegative(value, field);
    }

    private static long readNonNegative(JsonNode value, String field) {
        if (!value.isIntegralNumber() || !value.canConvertToLong() || value.longValue() < 0) {
            throw new InvalidPricingException(field + " must be a non-negative integer");
        }
        return value.longValue();
    }

    private static List<Tier> tiers(JsonNode config) {
        JsonNode array = config.get("tiers");
        if (array == null || !array.isArray() || array.isEmpty()) {
            throw new InvalidPricingException("tiers must be a non-empty array");
        }
        List<Tier> tiers = new ArrayList<>();
        long previous = -1L;
        boolean sawUnbounded = false;
        for (JsonNode node : array) {
            if (node == null || !node.isObject()) {
                throw new InvalidPricingException("each tier must be an object");
            }
            long unit = requiredMinor(node, "unit_minor");
            JsonNode upTo = node.get("up_to_qty");
            if (upTo == null || upTo.isNull()) {
                if (sawUnbounded) {
                    throw new InvalidPricingException("only one unbounded tier is allowed");
                }
                sawUnbounded = true;
                tiers.add(new Tier(0L, unit, true));
                continue;
            }
            if (sawUnbounded) {
                throw new InvalidPricingException("unbounded tier must be last");
            }
            long bound = readNonNegative(upTo, "up_to_qty");
            if (bound <= previous) {
                throw new InvalidPricingException("tiers must be strictly ascending");
            }
            previous = bound;
            tiers.add(new Tier(bound, unit, false));
        }
        return tiers;
    }

    private record Tier(long upToQty, long unitMinor, boolean unbounded) {
    }
}
