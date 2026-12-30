# Evolução futura: menores e dependentes

Status: **não implementado**. Desde 30/12/2026 o SafeCircle é destinado a
maiores de 18 anos (autodeclaração; política de privacidade, seção 10, e
termos de uso, seção 3).

Este documento registra o que precisa existir antes de oferecer contas para
crianças, adolescentes ou dependentes. Nada disso deve ser ativado sem nova
decisão do proprietário e revisão jurídica.

## Requisitos

1. **Consentimento do responsável legal** (LGPD, art. 14): específico e em
   destaque, dado por pelo menos um dos pais ou responsável, com verificação
   razoável de que é mesmo o responsável.
2. **Conta de dependente vinculada** à conta do responsável, que pode ver,
   exportar e excluir os dados do dependente.
3. **Mínimo de dados**: nada além do necessário para a segurança (art. 14, §4º);
   sem foto obrigatória, sem rastreamento contínuo por padrão.
4. **Limites de visibilidade e retenção** próprios para dependentes:
   compartilhamento só com o grupo do responsável; prazos curtos.
5. **Google Play — Política de Famílias**: declarar faixas etárias abaixo de 13
   anos aciona requisitos de SDK (o Maps SDK e o FCM precisam constar como
   permitidos para Famílias ou ser substituídos), anúncios (nenhum) e conteúdo.
   Rever a Data Safety e a classificação de conteúdo.
6. **Apple**: categoria Kids não se aplica; revisar a idade da App Store.
7. **Textos**: política de privacidade, termos, ficha da loja e telas do app
   atualizados antes da publicação.

## Fora do escopo enquanto 18+

- Sem coleta de data de nascimento ou documentos.
- Sem bloqueio automático de contas existentes.
