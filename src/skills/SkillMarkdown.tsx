import { Fragment, useMemo } from 'react';
import type { ReactNode } from 'react';
import { marked } from 'marked';
import type { MarkedToken, Token } from 'marked';

function linkTarget(href: string) {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function render(tokens: Token[] = []): ReactNode {
  return tokens.map((token, index) => <Fragment key={index}>{renderToken(token as MarkedToken)}</Fragment>);
}

function renderToken(token: MarkedToken): ReactNode {
  switch (token.type) {
    case 'heading': {
      const Heading = token.depth <= 2 ? 'h4' : token.depth === 3 ? 'h5' : 'h6';
      return <Heading>{render(token.tokens)}</Heading>;
    }
    case 'paragraph': return <p>{render(token.tokens)}</p>;
    case 'text': return token.tokens ? render(token.tokens) : token.text;
    case 'strong': return <strong>{render(token.tokens)}</strong>;
    case 'em': return <em>{render(token.tokens)}</em>;
    case 'del': return <del>{render(token.tokens)}</del>;
    case 'codespan': return <code>{token.text}</code>;
    case 'code': return <pre><code>{token.text}</code></pre>;
    case 'br': return <br />;
    case 'hr': return <hr />;
    case 'blockquote': return <blockquote>{render(token.tokens)}</blockquote>;
    case 'link': {
      const href = linkTarget(token.href);
      return href ? <a href={href}>{render(token.tokens)}</a> : render(token.tokens);
    }
    case 'image': return token.text;
    case 'list': {
      const List = token.ordered ? 'ol' : 'ul';
      return <List start={token.ordered && typeof token.start === 'number' ? token.start : undefined}>
        {token.items.map((item, index) => <li key={index}>{render(item.tokens)}</li>)}
      </List>;
    }
    case 'table':
      return <div className="skill-markdown-table" tabIndex={0} role="region" aria-label="办理方法表格">
        <table><thead><tr>{token.header.map((cell, index) => <th key={index} scope="col">{render(cell.tokens)}</th>)}</tr></thead>
          <tbody>{token.rows.map((row, index) => <tr key={index}>
            {row.map((cell, column) => <td key={column}>{render(cell.tokens)}</td>)}
          </tr>)}</tbody>
        </table>
      </div>;
    default: return token.type === 'space' ? null : token.raw;
  }
}

export default function SkillMarkdown({ text }: { text: string }) {
  const tokens = useMemo(() => marked.lexer(text, { gfm: true }), [text]);
  return <div className="skill-markdown">{render(tokens)}</div>;
}
