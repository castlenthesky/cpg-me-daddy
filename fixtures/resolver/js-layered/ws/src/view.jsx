import { route } from './main.mjs';

export function Item({ name }) {
  return <li onClick={() => route(name)}>{name}</li>;
}

export default function List(props) {
  return <ul>{props.items.map((item) => <Item name={item} />)}</ul>;
}
