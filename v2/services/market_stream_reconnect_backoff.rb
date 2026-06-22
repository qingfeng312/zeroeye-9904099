# frozen_string_literal: true

module MarketStreamReconnectBackoff
  module_function

  def delay(attempt, base_delay:, max_delay:, jitter: 0.0, random: Random::DEFAULT)
    raise ArgumentError, 'attempt must be non-negative' if attempt.negative?
    raise ArgumentError, 'base_delay must be positive' unless base_delay.positive?
    raise ArgumentError, 'max_delay must be positive' unless max_delay.positive?
    raise ArgumentError, 'jitter must be between 0.0 and 1.0' unless jitter.between?(0.0, 1.0)

    base = [base_delay * (2**attempt), max_delay].min
    return normalize(base) if jitter.zero?

    offset = base * jitter * ((random.rand * 2.0) - 1.0)
    normalize([[base + offset, 0.0].max, max_delay].min)
  end

  def normalize(value)
    value == value.to_i ? value.to_i : value
  end
end
