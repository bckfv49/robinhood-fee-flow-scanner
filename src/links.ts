const owner = 'bckfv49'
const project = 'robinhood-fee-flow-scanner'
export const pagesURL = `https://${owner}.github.io/${project}/`
export const repositoryURL = `https://github.com/${owner}/${project}`

export function siteLinks(html: string) {
  return html.replaceAll('{{pagesURL}}', pagesURL).replaceAll('{{repositoryURL}}', repositoryURL)
}
