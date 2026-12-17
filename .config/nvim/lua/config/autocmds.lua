vim.api.nvim_create_autocmd("FileType", {
  pattern = { "markdown", "text" },
  callback = function()
    vim.opt_local.spell = false
  end,
})

vim.filetype.add({
  extension = {
    ghostty = "conf",
  },
})
