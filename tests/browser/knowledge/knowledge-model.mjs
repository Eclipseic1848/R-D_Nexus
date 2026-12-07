export async function answerFromRetrievedPassage({ input, tools }) {
  const search = tools.find(tool => tool.name === 'search_knowledge');
  const { passages } = await search.execute({ query: input.question });
  const source = passages[0];
  return { value: source ? { status: 'answered', answer: source.excerpt, sourceIds: [source.id] }
    : { status: 'not_found', answer: '没有找到相关记录。', sourceIds: [] } };
}
