// xUnit style: facts, theories with inline and member data, fixtures, async assertions.
using System.Collections.Generic;
using System.Threading.Tasks;
using Xunit;

namespace Shop.Tests;

public class PricingTests : IClassFixture<DatabaseFixture>, IAsyncLifetime
{
    private readonly DatabaseFixture _fixture;

    public PricingTests(DatabaseFixture fixture) => _fixture = fixture;

    public static TheoryData<decimal, decimal> Discounts => new()
    {
        { 100m, 90m },
        { 0m, 0m },
    };

    [Fact]
    public void Total_is_zero_for_an_empty_cart() => Assert.Equal(0m, new Cart().Total);

    [Theory]
    [InlineData(1, 2, 3)]
    [InlineData(-1, 1, 0)]
    public void Adds(int a, int b, int expected) => Assert.Equal(expected, a + b);

    [Theory, MemberData(nameof(Discounts))]
    public void Applies_discount(decimal price, decimal expected)
    {
        var actual = Pricing.Apply(price, percent: 10);
        Assert.Equal(expected, actual, precision: 2);
    }

    [Fact(Skip = "flaky on CI")]
    public async Task Throws_on_negative()
    {
        var ex = await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => Pricing.ApplyAsync(-1m));
        Assert.Contains("price", ex.Message, StringComparison.Ordinal);
    }

    public ValueTask InitializeAsync() => ValueTask.CompletedTask;
    public ValueTask DisposeAsync() { _fixture.Reset(); return default; }
}
