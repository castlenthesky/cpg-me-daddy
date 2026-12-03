export class Counter extends Component<Props> {
  count = 0;
  increment(step: number) {
    return <span>{this.count + step}</span>;
  }
}

export const Badge = ({ label }: { label: string }) => <b>{label}</b>;
]
function Panel(title: string, open?: boolean) {
  return <div>{title}</div>;
}
