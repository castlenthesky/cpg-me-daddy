// ASP.NET Core style: attributes, DI through primary constructors, async actions, minimal APIs.
using System.Threading;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;

namespace Shop.Web.Controllers;

[ApiController]
[Route("api/[controller]")]
public sealed class OrdersController(IOrderService orders, ILogger<OrdersController> logger) : ControllerBase
{
    [HttpGet("{id:int}")]
    [ProducesResponseType(typeof(OrderDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<OrderDto>> Get(int id, CancellationToken cancellationToken = default)
    {
        logger.LogInformation("Fetching order {Id}", id);
        var order = await orders.FindAsync(id, cancellationToken).ConfigureAwait(false);
        return order is null ? NotFound() : Ok(order);
    }

    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateOrder request)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        var created = await orders.CreateAsync(request);
        return CreatedAtAction(nameof(Get), new { id = created.Id }, created);
    }
}

public static class Endpoints
{
    public static WebApplication MapShop(this WebApplication app)
    {
        var group = app.MapGroup("/shop").WithTags("Shop");
        group.MapGet("/ping", () => Results.Ok("pong"));
        group.MapPost("/echo", async (HttpContext ctx, [FromQuery] string? name) =>
        {
            await ctx.Response.WriteAsync($"hello {name ?? "world"}");
        });
        return app;
    }
}
