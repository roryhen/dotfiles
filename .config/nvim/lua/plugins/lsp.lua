return {
  {
    "neovim/nvim-lspconfig",
    ---@module 'lspconfig'
    ---@class (partial) PartialLspConfig : lspconfig.Config
    opts = {
      inlay_hints = { enabled = false },
      servers = {
        -- Disabled when NVIM_DISABLE_COPILOT is set (e.g. via the repo's mise.toml [env])
        copilot = { enabled = vim.env.NVIM_DISABLE_COPILOT ~= "1" },
        astro = {},
        gh_actions_ls = {},
        tsc = {
          keys = {
            { "<leader>cu", LazyVim.lsp.action["source.removeUnused.ts"], desc = "Remove unused imports" },
          },
        },
      },
    },
  },
}
