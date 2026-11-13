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

Registration é real e usa PostgreSQL próprio, snapshots de eventos e atividades,
outbox e deduplicação de eventos. O Catalog recebe `registration.seats.changed`
e aplica somente revisões mais novas. Inscrições nunca chamam rotas internas de
vagas no Catalog; essas rotas foram removidas.

Os adapters HTTP propostos e os mocks antigos de inscrição/pagamento foram
removidos. Payment ainda não está implementado: inscrições pagas ficam pendentes
até expirar. Certificates é real: o participante lista e baixa a imagem PNG
(`/api/v1/certificates/me` e `/{id}/image`) e o organizador lista os da organização
(`/managed`). A emissão é feita pela API (`POST /api/v1/certificates`), ainda sem tela.
Outros serviços ausentes exibem placeholders explícitos ou estados
vazios. Indicadores de inscrições e ocupação usam dados reais; séries temporais
ainda não possuem backend e começam vazias.

O proxy de desenvolvimento não faz parte do build. Em produção é necessário
um proxy reverso para os mesmos caminhos ou configurar CORS ao usar uma origem
distinta em `VITE_API_BASE_URL`. O armazenamento do token no navegador não é
equivalente a um cookie HttpOnly; esta configuração não é uma solução de
segurança de produção.
