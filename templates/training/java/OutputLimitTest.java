package frc.training;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class OutputLimitTest {
    @Test
    void capsForwardRequest() {
        assertEquals(0.4, OutputLimit.limit(0.9), 1e-9);
    }

    @Test
    void capsReverseRequest() {
        assertEquals(-0.4, OutputLimit.limit(-0.9), 1e-9);
    }

    @Test
    void keepsRequestInsideLimit() {
        assertEquals(0.2, OutputLimit.limit(0.2), 1e-9);
    }
}
