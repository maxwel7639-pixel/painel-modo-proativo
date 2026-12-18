# Painel do Modo Proativo (pacote limpo para o Muse)

Painel que mostra, num lugar só, os projetos de freela que valem a pena, a
proposta pronta para você aprovar e o que já foi enviado. Ele nasce **zerado**:
sem cartão, sem lead, sem proposta, sem e-mail e sem chave de ninguém.

## O que ele faz

- **Busca ativa:** de 5 em 5 minutos (e no botão Atualizar) o seu Muse olha os
  e-mails conectados e as plataformas (99Freelas, Workana, LinkedIn) e põe
  cada projeto novo no painel, com nota de 0 a 10 e o motivo.
- **Análise simples:** cada cartão mostra o que é bom, o que é ruim e a
  conclusão, com o link direto para conferir.
- **Checagem sim/não:** antes de aprovar, o painel confere o rascunho da
  proposta (preço, prazo, exemplo, frase de abertura...). O botão Aprovar só
  libera quando a checagem passa ou quando você marca que assume as falhas.
- **Aprovar, agendar, enviar:** aprovou, ele envia na hora certa. Se a
  plataforma ainda não liberou, ele agenda e tenta de novo sozinho.
- **Status claro:** abas Esperando aprovação, Pendentes de envio (com o
  porquê), Enviadas, Responderam, Reunião, Fechadas.
- **Tema Claro ou Cinza**, e funciona no celular sem rolar para o lado.

Nada é enviado sem o seu clique em Aprovar.

## Como instalar (passo a passo)

1. Baixe esta pasta inteira para o seu computador.
2. No chat do seu Muse, anexe a pasta (ou o .zip dela) e cole:

   > Importe esta pasta como um Space novo chamado "Dashboard do Modo
   > Proativo". Use o `space.json` e o `package.json` daqui, rode as
   > migrations da pasta `drizzle/` em ordem e abra o painel. Ele deve
   > aparecer zerado.

3. Abra o painel. Deve aparecer "Painel novo, zerado" e todos os números em 0.
   Se aparecer qualquer cartão, pare e avise quem te mandou o pacote.

## Conferir item por item

Depois de instalar, siga o `CONFERIR.md`: 16 perguntas de Sim ou Não, cada
uma com print.

## Como configurar (cole no seu Muse depois de instalar)

Troque o que está entre colchetes e cole tudo de uma vez:

> Configure o Dashboard do Modo Proativo assim:
>
> 1. **Como trabalhar (SPEC):** antes de cada tarefa, escreva 3 linhas:
>    Tarefa, Limites, Pronto. Só diga "pronto" com prova (print ou número com
>    data). Nunca envie proposta, DM ou e-mail sem eu clicar em Aprovar no
>    painel.
> 2. **E-mail:** conecte o meu e-mail [seu e-mail de trabalho] e, se eu tiver,
>    o pessoal [seu e-mail pessoal]. Leia só avisos de projeto novo e
>    respostas de cliente de 99Freelas, Workana e LinkedIn.
> 3. **Plataformas:** eu uso [99Freelas / Workana / LinkedIn]. Entre com o meu
>    login salvo no navegador da nuvem; se pedir senha ou código, me chame.
> 4. **Busca ativa:** procure projetos de [o que você faz, ex.: edição de
>    vídeo] com valor a partir de [R$ ...]. Cada projeto novo entra como
>    "Aguardando decisão" com nota, motivo e rascunho de proposta.
> 5. **Painel:** nome [seu nome], Instagram da empresa [@...], Instagram
>    pessoal [@...], fuso [São Paulo ou o seu].
> 6. **Checagem sim/não:** a checagem que vem no pacote é genérica e serve
>    para qualquer serviço (preço, prazo, prova, sem oferta grátis, nota e
>    status). Se o meu serviço [o que você faz] tiver um item próprio, como
>    valor mensal, acrescente em `client/src/checagem.ts` com teste. Rode
>    `bun test client` e me mostre que passou.

Os campos do passo 5 também podem ser preenchidos no próprio painel, no
quadro **Configuração do painel**. O quadro **Modelo de resposta ao cliente**
guarda o seu serviço, o que entrega, a forma de pagamento e o próximo passo.

## Para testar sem medo

No quadro **Testar o botão Aprovar**, clique em **Criar cartão de teste**. Ele
não envia nada para ninguém e não entra nos números. Para apagar, abra o
cartão, clique em **Editar**, depois em **Apagar** e em **Confirmar exclusão**.
