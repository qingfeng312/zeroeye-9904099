# frozen_string_literal: true

require 'minitest/autorun'
require_relative 'market_stream_reconnect_backoff'

class MarketStreamReconnectBackoffTest < Minitest::Test
  class FixedRandom
    def initialize(*values)
      @values = values
    end

    def rand
      @values.shift || 0.5
    end
  end

  def test_initial_delay_uses_base_delay
    assert_equal 1, MarketStreamReconnectBackoff.delay(0, base_delay: 1, max_delay: 120)
    assert_equal 5, MarketStreamReconnectBackoff.delay(0, base_delay: 5, max_delay: 120)
  end

  def test_delay_grows_exponentially
    assert_equal 2, MarketStreamReconnectBackoff.delay(1, base_delay: 1, max_delay: 120)
    assert_equal 4, MarketStreamReconnectBackoff.delay(2, base_delay: 1, max_delay: 120)
    assert_equal 64, MarketStreamReconnectBackoff.delay(6, base_delay: 1, max_delay: 120)
  end

  def test_delay_is_capped_at_maximum
    assert_equal 120, MarketStreamReconnectBackoff.delay(7, base_delay: 1, max_delay: 120)
    assert_equal 120, MarketStreamReconnectBackoff.delay(20, base_delay: 1, max_delay: 120)
  end

  def test_jitter_stays_within_symmetric_bounds
    low = MarketStreamReconnectBackoff.delay(
      0,
      base_delay: 10,
      max_delay: 120,
      jitter: 0.2,
      random: FixedRandom.new(0.0)
    )
    high = MarketStreamReconnectBackoff.delay(
      0,
      base_delay: 10,
      max_delay: 120,
      jitter: 0.2,
      random: FixedRandom.new(1.0)
    )

    assert_in_delta 8.0, low, 0.0001
    assert_in_delta 12.0, high, 0.0001
  end

  def test_jitter_never_exceeds_maximum_cap
    delay = MarketStreamReconnectBackoff.delay(
      4,
      base_delay: 10,
      max_delay: 50,
      jitter: 0.5,
      random: FixedRandom.new(1.0)
    )

    assert_equal 50, delay
  end
end
