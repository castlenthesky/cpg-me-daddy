// EF Core style: entities, fluent configuration, LINQ method and query syntax, expression trees.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Linq.Expressions;

namespace Shop.Data
{
    public class Customer
    {
        public int Id { get; set; }
        public required string Name { get; init; }
        public virtual ICollection<Order> Orders { get; set; } = [];
        public DateTimeOffset? LastSeen { get; private set; }
    }

    public partial class ShopContext : DbContext
    {
        public DbSet<Customer> Customers => Set<Customer>();

        protected override void OnModelCreating(ModelBuilder modelBuilder)
        {
            modelBuilder.Entity<Customer>(b =>
            {
                b.HasKey(c => c.Id);
                b.Property(c => c.Name).HasMaxLength(200).IsRequired();
                b.HasMany(c => c.Orders).WithOne(o => o.Customer!).OnDelete(DeleteBehavior.Cascade);
            });
        }

        public IQueryable<string> RecentNames(DateTimeOffset since) =>
            from c in Customers
            where c.LastSeen >= since
            orderby c.Name descending, c.Id
            let upper = c.Name.ToUpperInvariant()
            select upper;

        public static Expression<Func<Customer, bool>> Active(int days)
        {
            var cutoff = DateTimeOffset.UtcNow.AddDays(-days);
            return c => c.LastSeen != null && c.LastSeen > cutoff;
        }

        public IEnumerable<IGrouping<int, Order>> ByYear() =>
            Customers.SelectMany(c => c.Orders).GroupBy(o => o.Placed.Year).Where(g => g.Count() > 1);
    }
}
