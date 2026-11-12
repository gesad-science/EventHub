# Integração

O navegador usa a mesma origem do Vite. O proxy encaminha `/auth` e `/api/v1`
ao Traefik em `http://127.0.0.1:8080`; sobrescreva com
`EVENTHUB_GATEWAY_URL` ao iniciar o Vite. Veja a sequência de inicialização e
credenciais de demonstração no [README](../README.md).

O adapter de identidade chama login e perfil reais e armazena o JWT na aba.
O cliente HTTP envia o bearer token; o Traefik usa ForwardAuth e o
auth-verifier para validar rotas protegidas. O catálogo expõe consultas
públicas e gestão autenticada com autorização por organização. Os adapters
validam e convertem os DTOs para os tipos usados nas telas.
No cadastro público, o organizador informa o nome de uma nova organização;
Identity cria ambos atomicamente e emite o `org_id` no JWT após o login.
Não há aprovação nem cadastro em uma organização existente neste protótipo.

As demais funcionalidades permanecem simuladas por padrão. Inscrições usam
uma cópia local da atividade obtida do catálogo; não modificam vagas reais.
Gráficos e métricas de inscrição são demonstrativos. `VITE_DATA_SOURCE=api`
seleciona adapters HTTP experimentais para esses outros serviços, cujos
contratos ainda não foram integrados.

O proxy de desenvolvimento não faz parte do build. Em produção é necessário
um proxy reverso para os mesmos caminhos ou configurar CORS ao usar uma origem
distinta em `VITE_API_BASE_URL`. O armazenamento do token no navegador não é
equivalente a um cookie HttpOnly; esta configuração não é uma solução de
segurança de produção.
