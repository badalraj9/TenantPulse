package com.tenantpulse.billing;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.tenantpulse.billing.PricingCalculator.InvalidPricingException;
import com.tenantpulse.billing.PricingCalculator.Result;
import org.junit.jupiter.api.Test;

class PricingCalculatorUnitTest {

    private final ObjectMapper mapper = new ObjectMapper();
    private final PricingCalculator calculator = new PricingCalculator();

    @Test
    void flatUsesBaseMinorOnly() throws Exception {
        Result result = calculator.calculate("FLAT", config("{\"base_minor\":499}"), 10_000L);

        assertEquals(499L, result.baseMinor());
        assertEquals(0L, result.usageMinor());
        assertEquals(499L, result.totalMinor());
    }

    @Test
    void tieredPricesWholeQuantityAtMatchedBracket() throws Exception {
        Result result = calculator.calculate("TIERED", tiers(), 20L);

        assertEquals(0L, result.baseMinor());
        assertEquals(40L, result.totalMinor(), "20 units x 2 (unbounded bracket), not marginal slices");
    }

    @Test
    void graduatedPricesEachMarginalSliceSeparately() throws Exception {
        Result result = calculator.calculate("GRADUATED", tiers(), 20L);

        assertEquals(70L, result.totalMinor(), "10 x 5 plus 10 x 2");
    }

    @Test
    void graduatedBoundedTiersAndZeroQuantity() throws Exception {
        JsonNode config = config("{\"tiers\":[{\"up_to_qty\":100,\"unit_minor\":10},"
                + "{\"up_to_qty\":200,\"unit_minor\":5}]}");

        assertEquals(1_250L, calculator.calculate("GRADUATED", config, 150L).totalMinor());
        assertEquals(0L, calculator.calculate("GRADUATED", config, 0L).totalMinor());
        assertEquals(750L, calculator.calculate("TIERED", config, 150L).totalMinor());
    }

    @Test
    void overageSupportsOptionalBaseMinor() throws Exception {
        JsonNode config = config("{\"base_minor\":100,\"included_qty\":50,\"overage_unit_minor\":3}");

        Result result = calculator.calculate("OVERAGE", config, 60L);

        assertEquals(100L, result.baseMinor());
        assertEquals(30L, result.usageMinor());
        assertEquals(130L, result.totalMinor());
        assertEquals(0L, calculator.calculate("OVERAGE", config, 20L).usageMinor());
    }

    @Test
    void multiplicationOverflowFailsCleanly() throws Exception {
        assertThrows(ArithmeticException.class,
                () -> calculator.calculate("TIERED", config("{\"tiers\":["
                        + "{\"up_to_qty\":null,\"unit_minor\":2}]}"), Long.MAX_VALUE));
    }

    @Test
    void invalidInputsAreRejected() throws Exception {
        for (String json : new String[]{
                "{\"tiers\":[{\"up_to_qty\":20,\"unit_minor\":1},{\"up_to_qty\":10,\"unit_minor\":2}]}",
                "{\"tiers\":[{\"up_to_qty\":10,\"unit_minor\":-1}]}",
                "{\"tiers\":[]}",
                "{\"tiers\":[{\"up_to_qty\":null,\"unit_minor\":1},{\"up_to_qty\":null,\"unit_minor\":2}]}",
                "{\"tiers\":[{\"up_to_qty\":null,\"unit_minor\":1},{\"up_to_qty\":10,\"unit_minor\":2}]}"}) {
            assertThrows(InvalidPricingException.class,
                    () -> calculator.calculate("GRADUATED", config(json), 5L), json);
        }
        assertThrows(InvalidPricingException.class,
                () -> calculator.calculate("FLAT", config("{\"base_minor\":-1}"), 1L));
        assertThrows(InvalidPricingException.class,
                () -> calculator.calculate("OVERAGE", config("{\"included_qty\":1}"), 1L));
        assertThrows(InvalidPricingException.class,
                () -> calculator.calculate("UNKNOWN", config("{}"), 1L));
        assertThrows(InvalidPricingException.class,
                () -> calculator.calculate("FLAT", config("{}"), -1L));
    }

    private JsonNode tiers() throws Exception {
        return config("{\"tiers\":[{\"up_to_qty\":10,\"unit_minor\":5},"
                + "{\"up_to_qty\":null,\"unit_minor\":2}]}");
    }

    private JsonNode config(String json) throws Exception {
        return mapper.readTree(json);
    }
}
