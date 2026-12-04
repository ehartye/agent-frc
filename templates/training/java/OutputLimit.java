package frc.training;

public final class OutputLimit {
    private OutputLimit() {}

    public static double limit(double requested) {
        return Math.min(0.4, requested);
    }
}
