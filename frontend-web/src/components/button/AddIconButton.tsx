import React from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router-dom';
import { LucideIcon, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

const AddIconButton = ({ link = '', className = '', ...props }) => {
  return (
    <Button asChild size="icon" className={cn('shrink-0', className)} {...props}>
      <RouterLink to={link}>
        <Plus aria-hidden="true" />
      </RouterLink>
    </Button>
  );
};

export default AddIconButton;

export const AddMenuButton = ({ menuList = [], label, className = '' }) => {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" aria-label={label} className={cn('min-w-0', className)}>
          <Plus className="size-4 md:hidden" aria-hidden="true" />
          <span className="hidden md:inline">{label}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[200px]">
        {menuList.map(item => (
          <DropdownMenuItem key={item.name} asChild>
            <RouterLink to={item.link} className="w-[200px] cursor-pointer">
              {item.name}
            </RouterLink>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

type AddMenuItem = { name: string; link: string; icon: LucideIcon; description?: string };

export const AddMenuIconButton = ({
  menuList,
  handleSelect,
  className = '',
}: {
  menuList: AddMenuItem[];
  handleSelect: (item: AddMenuItem) => void;
  className?: string;
}) => {
  const { t } = useTranslation();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t('common.addMenu')} className={className}>
          <Plus className="size-5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 p-1.5">
        {menuList.map(item => (
          <DropdownMenuItem key={item.link} className="min-h-9 gap-3 px-2.5 py-1.5" onSelect={() => handleSelect(item)}>
            <item.icon className="text-muted-foreground" aria-hidden="true" />
            <span className="flex min-w-0 flex-col">
              {item.name}
              {item.description && <span className="text-xs text-muted-foreground">{item.description}</span>}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export const SmallButton = props => {
  const { icon, className, ...rest } = props;

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className={cn('size-[38px] flex-none p-0 text-foreground', className)}
      {...rest}
    >
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512" fill="currentColor" className="size-4">
        {icon}
      </svg>
    </Button>
  );
};

export const AddButton = props => {
  const { t } = useTranslation();
  return (
    <SmallButton
      aria-label={t('common.addItem')}
      data-add-item
      icon={
        <path d="M256 80c0-17.7-14.3-32-32-32s-32 14.3-32 32V224H48c-17.7 0-32 14.3-32 32s14.3 32 32 32H192V432c0 17.7 14.3 32 32 32s32-14.3 32-32V288H400c17.7 0 32-14.3 32-32s-14.3-32-32-32H256V80z" />
      }
      {...props}
    />
  );
};

export const RemoveButton = props => {
  const { t } = useTranslation();
  return (
    <SmallButton
      aria-label={t('common.removeItem')}
      icon={
        <path d="M432 256c0 17.7-14.3 32-32 32L48 288c-17.7 0-32-14.3-32-32s14.3-32 32-32l352 0c17.7 0 32 14.3 32 32z" />
      }
      {...props}
    />
  );
};

export const MenuButton = ({ menuList = [], handleSelect = null, icon, title, className = '' }) => {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" className={cn('flex-row items-center justify-center gap-2 rounded-lg px-4', className)}>
          {icon}
          {title}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[200px]">
        {menuList.map(item => (
          <DropdownMenuItem
            key={item.name}
            className="w-[200px]"
            onSelect={() => {
              if (handleSelect) {
                handleSelect(item);
              }
            }}
          >
            {item.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
